import { createHash, randomBytes } from "node:crypto";

/**
 * Invite tokens, hashed at rest.
 * The link a recipient receives carries the raw token (256-bit random),
 * but the database only stores sha256(raw token) — a database leak is
 * never a list of usable invite links. Lookups hash the presented
 * token and match on token_hash. There is no plaintext column.
 */

export function generateInviteToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export interface InviteRow {
  id: string;
  org_id: string;
  email: string;
  role: string;
  accepted_at: string | null;
  expires_at: string;
  revoked_at?: string | null;
  organizations?: { name: string } | { name: string }[] | null;
}

type InviteQuery = {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: string) => {
        maybeSingle: () => Promise<{ data: InviteRow | null }>;
      };
    };
  };
};

/** Look up an invite by its link token (hash match only). */
export async function findInviteByToken(
  svc: InviteQuery,
  token: string
): Promise<InviteRow | null> {
  const cols =
    "id, org_id, email, role, accepted_at, expires_at, revoked_at, organizations(name)";
  const { data } = await svc
    .from("organization_invites")
    .select(cols)
    .eq("token_hash", hashInviteToken(token))
    .maybeSingle();
  return data;
}

export function inviteIsUsable(invite: InviteRow | null): invite is InviteRow {
  if (!invite) return false;
  if (invite.accepted_at) return false;
  if (invite.revoked_at) return false;
  return new Date(invite.expires_at).getTime() >= Date.now();
}
