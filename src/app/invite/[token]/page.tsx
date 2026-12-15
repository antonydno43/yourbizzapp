import Link from "next/link";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { Logo } from "@/components/brand";
import { SignOutButton } from "@/components/signout-button";
import { acceptInvite } from "../actions";
import { findInviteByToken } from "@/lib/invite-token";

export default async function InvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const svc = await createServiceClient();
  const invite = await findInviteByToken(
    svc as unknown as Parameters<typeof findInviteByToken>[0],
    token,
  );

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const expired = invite ? new Date(invite.expires_at).getTime() < Date.now() : false;
  const revoked = !!invite?.revoked_at;
  const orgName = (invite?.organizations as unknown as { name: string } | null)?.name ?? "a workspace";
  const emailMismatch =
    !!user && !!invite && (user.email ?? "").toLowerCase() !== invite.email.toLowerCase();

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <Logo />
        </div>
        <div className="anim-pop rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-xl shadow-slate-900/5">
          <h1 className="text-xl font-bold text-slate-900">Team invite</h1>
          {!invite || expired || revoked ? (
            <p className="mt-4 text-sm text-slate-500">
              This invite link is invalid, revoked, or has expired. Ask the workspace admin
              for a new one.
            </p>
          ) : invite.accepted_at ? (
            <>
              <p className="mt-4 text-sm text-slate-600">
                This invite was already accepted. Head to your dashboard.
              </p>
              <Link
                href="/dashboard"
                className="mt-6 block rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Go to dashboard
              </Link>
            </>
          ) : (
            <>
              <p className="mt-4 text-sm text-slate-600">
                You&apos;ve been invited to join{" "}
                <strong className="text-slate-900">{orgName}</strong> as{" "}
                <strong className="text-slate-900">{invite.role}</strong>.
              </p>
              <p className="mt-2 text-xs text-slate-400">Invite sent to {invite.email}</p>
              {!user ? (
                <div className="mt-6 space-y-2">
                  <Link
                    href={`/login?next=/invite/${token}`}
                    className="block rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700"
                  >
                    Log in to accept
                  </Link>
                  <Link
                    href={`/signup?next=/invite/${token}`}
                    className="block rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Create an account to accept
                  </Link>
                  <p className="pt-1 text-xs text-slate-400">
                    New here? Sign up with {invite.email} and you&apos;ll land
                    back here to accept.
                  </p>
                </div>
              ) : emailMismatch ? (
                <div className="mt-6 space-y-3">
                  <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
                    This invite is for {invite.email}, but you&apos;re signed in
                    as {user.email}.
                  </p>
                  <SignOutButton />
                  <p className="text-xs text-slate-400">
                    Sign out, then sign in with the invited email address.
                  </p>
                </div>
              ) : (
                <form action={acceptInvite.bind(null, token)} className="mt-6">
                  <button
                    type="submit"
                    className="w-full rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700"
                  >
                    Accept invite — join {orgName}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
