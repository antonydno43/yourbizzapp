import { cookies } from "next/headers";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { effectivePlanId, type PlanId } from "@/lib/plans";

export type OrgRole = "owner" | "admin" | "manager" | "rep" | "viewer";

export interface OrgContext {
  orgId: string;
  orgName: string;
  orgSlug: string;
  plan: string;
  /** Plan whose limits apply now (Growth during the free trial). */
  effectivePlan: PlanId;
  trialEndsAt: string | null;
  role: OrgRole;
  userId: string;
  /** Assigned custom role (per-app none/view/edit), if any. */
  customRoleName: string | null;
  customPermissions: Record<string, string> | null;
}

export interface UserOrg {
  orgId: string;
  orgName: string;
  plan: string;
  role: OrgRole;
}

const ACTIVE_ORG_COOKIE = "yourbizz_org_id";

interface MembershipRow {
  role: OrgRole;
  custom_role_id?: string | null;
  custom_roles?: { name: string; permissions: Record<string, string> } | null;
  organizations: { id: string; name: string; slug: string; plan: string; trial_ends_at: string | null };
}

const listMemberships = cache(async function listMemberships(): Promise<{ userId: string; rows: MembershipRow[] } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  let { data } = await supabase
    .from("organization_members")
    .select("role, custom_role_id, custom_roles(name, permissions), organizations!inner(id, name, slug, plan, trial_ends_at)")
    .eq("profile_id", user.id)
    .order("created_at", { ascending: false });
  if (!data) {
    // custom_role_id arrives with the phases6-10 migration; degrade.
    ({ data } = await supabase
      .from("organization_members")
      .select("role, organizations!inner(id, name, slug, plan, trial_ends_at)")
      .eq("profile_id", user.id)
      .order("created_at", { ascending: false }) as { data: typeof data });
  }
  const rows = ((data ?? []) as unknown as MembershipRow[]).filter((m) => !!m.organizations);
  return { userId: user.id, rows };
});

/**
 * Resolve the user's active organization. A member of several workspaces
 * (their own + ones they were invited to) switches with a cookie; the
 * cookie is only honored when it names an org they actually belong to,
 * so it can never be used to access another tenant.
 */
export const getOrgContext = cache(async function getOrgContext(): Promise<OrgContext | null> {
  const memberships = await listMemberships();
  if (!memberships || memberships.rows.length === 0) return null;

  let activeId: string | null = null;
  try {
    activeId = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value ?? null;
  } catch {
    activeId = null;
  }
  let picked = memberships.rows[0];
  if (activeId) {
    const found = memberships.rows.find((m) => m.organizations.id === activeId);
    if (found) picked = found;
  }
  const org = picked.organizations;
  return {
    orgId: org.id,
    orgName: org.name,
    orgSlug: org.slug,
    plan: org.plan,
    effectivePlan: effectivePlanId(org.plan, org.trial_ends_at),
    trialEndsAt: org.trial_ends_at ?? null,
    role: picked.role,
    userId: memberships.userId,
    customRoleName: picked.custom_roles?.name ?? null,
    customPermissions: picked.custom_roles?.permissions ?? null,
  };
});

/** Every workspace the user belongs to, for the switcher. */
export const getUserOrgs = cache(async function getUserOrgs(): Promise<UserOrg[]> {
  const memberships = await listMemberships();
  if (!memberships) return [];
  return memberships.rows.map((m) => ({
    orgId: m.organizations.id,
    orgName: m.organizations.name,
    plan: m.organizations.plan,
    role: m.role,
  }));
});

/** Roles allowed to edit shared configuration. */
export function canManage(role: OrgRole): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}

/** Roles allowed to delete records. */
export function canDelete(role: OrgRole): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}

/**
 * Strict invite rules: nobody is ever invited as owner; only the owner
 * may invite admins. Returns an error message, or null when allowed.
 */
export function inviteRoleError(actorRole: OrgRole, targetRole: string): string | null {
  if (!["owner", "admin"].includes(actorRole)) {
    return "Only the workspace owner or an admin can invite members.";
  }
  if (targetRole === "owner") {
    return "Owner can never be granted by invite — ownership stays with the workspace creator.";
  }
  if (actorRole === "admin" && targetRole === "admin") {
    return "Only the owner can invite admins.";
  }
  if (!["admin", "manager", "rep", "viewer"].includes(targetRole)) {
    return "Unknown role.";
  }
  return null;
}
