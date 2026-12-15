import { createServiceClient } from "@/lib/supabase/server";
import { verifyUnsubscribeToken } from "@/lib/unsubscribe";
import { redirect } from "next/navigation";
import { Logo } from "@/components/brand";
import { SubmitButton } from "@/components/submit-button";

async function confirmUnsubscribe(formData: FormData) {
  "use server";
  const org = String(formData.get("org") ?? "");
  const email = String(formData.get("email") ?? "").toLowerCase();
  const token = String(formData.get("token") ?? "");
  if (!verifyUnsubscribeToken(org, email, token)) return;
  const svc = await createServiceClient();
  await svc.from("email_suppressions").upsert(
    { org_id: org, email, reason: "unsubscribed" },
    { onConflict: "org_id,email", ignoreDuplicates: true }
  );
  await svc
    .from("sequence_enrollments")
    .update({ status: "unsubscribed" })
    .eq("org_id", org)
    .eq("email", email)
    .eq("status", "active");
  redirect("/unsubscribe?done=1");
}

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string; email?: string; token?: string; done?: string }>;
}) {
  const { org = "", email = "", token = "", done } = await searchParams;
  const valid = !!org && !!email && verifyUnsubscribeToken(org, email, token);

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <Logo />
        </div>
        <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-xl shadow-slate-900/5">
          {done ? (
            <>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">You are unsubscribed</h1>
              <p className="mt-2 text-sm text-slate-500">
                Done. You will not receive further marketing emails from this business.
              </p>
            </>
          ) : valid ? (
            <>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Unsubscribe?
              </h1>
              <p className="mt-2 text-sm text-slate-500">
                {email} will stop receiving marketing emails from this
                business. Transactional mail (invoices, receipts) may still
                be sent.
              </p>
              <form action={confirmUnsubscribe} className="mt-6">
                <input type="hidden" name="org" value={org} />
                <input type="hidden" name="email" value={email} />
                <input type="hidden" name="token" value={token} />
                <SubmitButton
                  pendingText="Unsubscribing…"
                  className="w-full rounded-xl bg-slate-900 py-3 text-sm font-semibold text-white hover:bg-slate-800"
                >
                  Yes, unsubscribe me
                </SubmitButton>
              </form>
            </>
          ) : (
            <>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Link expired
              </h1>
              <p className="mt-2 text-sm text-slate-500">
                This unsubscribe link is invalid. Please use the link from
                the most recent email you received.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
