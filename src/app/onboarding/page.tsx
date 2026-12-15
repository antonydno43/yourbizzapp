import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createWorkspace } from "./actions";
import { inputCls } from "@/components/ui";
import { Logo } from "@/components/brand";
import { SubmitButton } from "@/components/submit-button";

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const params = await searchParams;

  // Members may create additional workspaces — the switcher moves between them.
  const { data: membership } = await supabase
    .from("organization_members")
    .select("id")
    .eq("profile_id", user.id)
    .limit(1)
    .maybeSingle();
  const hasWorkspace = !!membership;

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <Logo />
        </div>
        <div className="anim-pop rounded-3xl border border-slate-200 bg-white p-8 shadow-xl shadow-slate-900/5">
          {params.error && (
            <p className="mb-5 rounded-xl bg-red-50 px-4 py-3 text-sm leading-relaxed text-red-700">
              {params.error}
            </p>
          )}
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {hasWorkspace ? "Create another workspace" : "Name your workspace"}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {hasWorkspace
              ? "You already have a workspace — this one will be added alongside it, and you can switch between them anytime."
              : "This is your company's home in YourBizz — leads, deals, team and billing all live here."}
          </p>
          <form action={createWorkspace} className="mt-6 space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">
                Company / team name
              </label>
              <input
                name="name"
                required
                placeholder="Acme Corp"
                className={inputCls}
              />
            </div>
            <SubmitButton
              pendingText="Creating your workspace…"
              className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700"
            >
              Create workspace →
            </SubmitButton>
          </form>
          <p className="mt-4 text-xs leading-relaxed text-slate-400">
            We&apos;ll set up your default sales pipeline (Qualification →
            Closed Won), a welcome workflow and your free plan automatically.
          </p>
        </div>
      </div>
    </div>
  );
}
