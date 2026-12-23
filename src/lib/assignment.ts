import { createServiceClient } from "@/lib/supabase/server";
import { chooseAssignmentRule, type AssignmentRule } from "./crm-depth";

/**
 * Lead assignment rules: among active rules matching the lead's
 * source (or 'any'), territory and minimum score, the most specific
 * rule wins; ties break round-robin (least recently assigned).
 * Best-effort — returns null when no rule matches or the table is
 * not migrated yet. Degrades to source-only matching pre-migration
 * (territory/min_score columns arrive with 20261223230000).
 */
export async function pickAssignee(
  orgId: string,
  source: string,
  lead: { territory?: string | null; score?: number | null } = {}
): Promise<string | null> {
  try {
    const svc = await createServiceClient();
    let rules: AssignmentRule[] | null = null;
    const full = await svc
      .from("assignment_rules")
      .select("id, assignee_id, source, territory, min_score, last_assigned_at, active")
      .eq("org_id", orgId)
      .eq("active", true);
    if (!full.error) {
      rules = (full.data ?? []) as AssignmentRule[];
    } else {
      const basic = await svc
        .from("assignment_rules")
        .select("id, assignee_id, source, last_assigned_at, active")
        .eq("org_id", orgId)
        .eq("active", true);
      if (basic.error) return null;
      rules = (basic.data ?? []) as AssignmentRule[];
    }
    const rule = chooseAssignmentRule(rules, {
      source,
      territory: lead.territory ?? null,
      score: lead.score ?? null,
    });
    if (!rule) return null;
    await svc
      .from("assignment_rules")
      .update({ last_assigned_at: new Date().toISOString() })
      .eq("id", rule.id)
      .eq("org_id", orgId);
    return rule.assignee_id;
  } catch {
    return null;
  }
}
