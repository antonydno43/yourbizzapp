/**
 * App-level permission checks for tools / Customer 360 / search
 * (Phase 4, spec §15 + §18.13). Pure — the same decision at plan time
 * and again at execution time.
 *
 * Model (existing): workspace role owner|admin|manager|rep|viewer,
 * plus optional custom role per-app none|view|edit. Owner/admin are
 * never restricted by a custom role (matches dashboard layout).
 * Viewer is read-only everywhere. A custom role can only narrow.
 */
import type { OrgRole } from "../org.ts";

export interface PermissionContext {
  role: OrgRole;
  customPermissions: Record<string, string> | null;
}

export type AccessLevel = "view" | "edit";

/** App ids match src/lib/apps.ts (crm, quotes, books, desk, …). */
export function appAccess(
  ctx: PermissionContext,
  app: string
): "none" | "view" | "edit" {
  if (ctx.role === "owner" || ctx.role === "admin") return "edit";
  let level: "none" | "view" | "edit" = ctx.role === "viewer" ? "view" : "edit";
  const custom = ctx.customPermissions?.[app];
  if (custom === "none") return "none";
  if (custom === "view") level = "view";
  // custom "edit" never widens a viewer.
  return level;
}

export function canAccess(
  ctx: PermissionContext,
  app: string,
  need: AccessLevel
): boolean {
  const have = appAccess(ctx, app);
  if (have === "none") return false;
  if (need === "view") return true;
  return have === "edit";
}

/**
 * Extra-strict gates (Phase 6): People/payroll and finance figures are
 * role-gated on top of app access. A custom role can never widen these
 * — payroll is owner/admin only, finance summaries need manager+.
 */
export type MinRole = "manager" | "owner_admin";

const ROLE_RANK: Record<OrgRole, number> = {
  viewer: 0, rep: 1, manager: 2, admin: 3, owner: 4,
};

export function minRoleError(
  ctx: PermissionContext, minRole: MinRole, what: string
): string | null {
  const need = minRole === "owner_admin" ? ROLE_RANK.admin : ROLE_RANK.manager;
  if (ROLE_RANK[ctx.role] >= need) return null;
  return minRole === "owner_admin"
    ? `${what} is restricted to the workspace owner and admins — your role cannot see it.`
    : `${what} is restricted to managers and above — your role cannot see it.`;
}

/** Human reason for a denial, or null when allowed. */
export function permissionError(
  ctx: PermissionContext,
  app: string,
  need: AccessLevel
): string | null {
  if (canAccess(ctx, app, need)) return null;
  if (appAccess(ctx, app) === "none")
    return `Your role has no access to ${app} in this workspace.`;
  return `Your role can view ${app} but not change it.`;
}
