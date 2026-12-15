import type { SupabaseClient, User } from "@supabase/supabase-js";

/**
 * Guarantee a public.profiles row exists for a signed-in user.
 *
 * The on_auth_user_created trigger creates it at signup, but accounts
 * created BEFORE the core migration was applied have no profile row —
 * and organization_members.profile_id references profiles(id), so
 * workspace creation and invite acceptance would fail with a foreign
 * key violation. Upserting here (allowed by the "profiles self
 * insertable" RLS policy, and by the service client) makes both flows
 * self-healing for those accounts and any future trigger race.
 */
export async function ensureProfile(
  client: SupabaseClient,
  user: Pick<User, "id" | "email" | "user_metadata">
): Promise<void> {
  const email = user.email ?? "";
  const fullName =
    (user.user_metadata?.full_name as string | undefined) ||
    email.split("@")[0] ||
    null;
  await client
    .from("profiles")
    .upsert(
      { id: user.id, email, full_name: fullName },
      { onConflict: "id", ignoreDuplicates: true }
    );
  // DPDP consent record: stamp first time only (schema-gated, best-effort).
  await client
    .from("profiles")
    .update({ consent_at: new Date().toISOString() })
    .eq("id", user.id)
    .is("consent_at", null)
    .then(() => undefined, () => undefined);
}
