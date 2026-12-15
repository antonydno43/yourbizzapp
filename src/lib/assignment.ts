import { createServiceClient } from "@/lib/supabase/server";

/**
 * Round-robin lead assignment: among active rules matching the lead
 * source (or 'any'), pick the assignee who was assigned least
 * recently. Best-effort — returns null when no rule exists.
 */
export async function pickAssignee(
  orgId: string,
  source: string
): Promise<string | null> {
  try {
    const svc = await createServiceClient();
    const { data: rules } = await svc
      .from("assignment_rules")
      .select("id, assignee_id, source, last_assigned_at")
      .eq("org_id", orgId)
      .eq("active", true)
      .in("source", [source, "any"])
      .order("last_assigned_at", { ascending: true, nullsFirst: true })
      .limit(1);
    const rule = rules?.[0];
    if (!rule) return null;
    await svc.from("assignment_rules")
      .update({ last_assigned_at: new Date().toISOString() })
      .eq("id", rule.id);
    return rule.assignee_id as string;
  } catch {
    return null;
  }
}
