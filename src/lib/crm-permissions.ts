import type { SupabaseClient } from "@supabase/supabase-js";
import {
  resolveFieldAccess,
  normalizeScoringWeights,
  type CrmEntity,
  type FieldAccess,
  type ScoringWeights,
} from "./crm-depth";
import { scoreLead } from "./ai-engine";

/**
 * Server-side loaders for Phase 2 CRM depth. Every loader degrades
 * gracefully pre-migration: no field-permission table = no hidden
 * fields; no scoring-settings table = default weights. Enforcement
 * (column exclusion, payload guards) happens in the callers using
 * the pure helpers in crm-depth.ts.
 */

export async function loadFieldAccess(
  supabase: SupabaseClient,
  orgId: string,
  entity: CrmEntity,
  role: string
): Promise<Map<string, FieldAccess>> {
  if (role === "owner" || role === "admin") {
    return resolveFieldAccess([], entity, role);
  }
  const { data, error } = await supabase
    .from("crm_field_permissions")
    .select("entity, field, role, access")
    .eq("org_id", orgId)
    .eq("entity", entity)
    .eq("role", role);
  if (error) return resolveFieldAccess([], entity, role);
  return resolveFieldAccess(data ?? [], entity, role);
}

export async function loadScoringWeights(
  supabase: SupabaseClient,
  orgId: string
): Promise<ScoringWeights> {
  const { data, error } = await supabase
    .from("lead_scoring_settings")
    .select("weights")
    .eq("org_id", orgId)
    .maybeSingle();
  if (error || !data) return normalizeScoringWeights(null);
  return normalizeScoringWeights(data.weights);
}

export interface LeadScoreRow {
  id: string;
  source: string;
  status: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  created_at: string;
  score: number;
  rating: string;
}

/**
 * Recompute a lead's STORED score from real engagement (audit R6:
 * the stored score used to be computed with zero activity, so it
 * disagreed with the detail-page breakdown). Writes only when the
 * score/band changed, records lead_score_history when that table
 * exists, and returns the live score either way. Best-effort: a
 * failure returns the computed score without throwing, because the
 * caller's own mutation already succeeded.
 */
export async function refreshLeadScore(
  supabase: SupabaseClient,
  orgId: string,
  lead: LeadScoreRow,
  weights?: ScoringWeights
): Promise<{ score: number; band: "hot" | "warm" | "cold"; reasons: string[] }> {
  const w = weights ?? (await loadScoringWeights(supabase, orgId));
  const [{ data: acts }, { data: notes }] = await Promise.all([
    supabase.from("activities").select("created_at")
      .eq("org_id", orgId).eq("related_type", "lead").eq("related_id", lead.id)
      .order("created_at", { ascending: false }).limit(50),
    supabase.from("notes").select("created_at")
      .eq("org_id", orgId).eq("related_type", "lead").eq("related_id", lead.id)
      .order("created_at", { ascending: false }).limit(50),
  ]);
  const engagement = [...(acts ?? []), ...(notes ?? [])]
    .map((r) => r.created_at as string)
    .sort()
    .reverse();
  const lastAct = engagement[0];
  const days = (iso: string) =>
    Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
  const result = scoreLead(
    {
      source: lead.source,
      status: lead.status,
      hasEmail: !!lead.email,
      hasPhone: !!lead.phone,
      hasCompany: !!lead.company,
      daysSinceCreated: days(lead.created_at),
      activityCount: Math.min(50, engagement.length),
      lastActivityDaysAgo: lastAct ? days(lastAct) : null,
    },
    w
  );
  if (result.score !== lead.score || result.band !== lead.rating) {
    const { data: updated } = await supabase
      .from("leads")
      .update({ score: result.score, rating: result.band })
      .eq("id", lead.id)
      .eq("org_id", orgId)
      .select("id");
    if (updated && updated.length > 0) {
      // History is additive schema; ignore pre-migration errors.
      await supabase.from("lead_score_history").insert({
        org_id: orgId,
        lead_id: lead.id,
        old_score: lead.score,
        new_score: result.score,
        band: result.band,
        reasons: result.reasons,
      });
    }
  }
  return result;
}

/** Workspace members for assign-to dropdowns. */
export async function loadMembers(
  supabase: SupabaseClient,
  orgId: string
): Promise<{ id: string; label: string }[]> {
  const { data } = await supabase
    .from("organization_members")
    .select("profile_id, profiles(full_name, email)")
    .eq("org_id", orgId);
  return (data ?? []).map((m) => {
    const prof = m.profiles as unknown as {
      full_name: string | null;
      email: string;
    } | null;
    return {
      id: m.profile_id as string,
      label: prof?.full_name ?? prof?.email ?? "Teammate",
    };
  });
}

/** True when `profileId` really belongs to this workspace. */
export async function isOrgMember(
  supabase: SupabaseClient,
  orgId: string,
  profileId: string
): Promise<boolean> {
  if (!profileId) return false;
  const { data } = await supabase
    .from("organization_members")
    .select("profile_id")
    .eq("org_id", orgId)
    .eq("profile_id", profileId)
    .maybeSingle();
  return !!data;
}
