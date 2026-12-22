import { createClient } from "@/lib/supabase/server";
import type { BuilderMember } from "@/components/workflow-builder";

/** Teammates for assign-owner / approver pickers (this workspace only). */
export async function loadBuilderMembers(orgId: string): Promise<BuilderMember[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("organization_members")
    .select("profile_id, role, profiles(full_name, email)")
    .eq("org_id", orgId)
    .limit(200)
    .then((r) => r, () => ({ data: null }));
  return (data ?? []).map((m) => {
    const profile = m.profiles as unknown as { full_name?: string; email?: string } | null;
    return {
      id: m.profile_id as string,
      label: `${profile?.full_name || profile?.email || "Teammate"}${m.role ? ` (${m.role})` : ""}`,
    };
  });
}
