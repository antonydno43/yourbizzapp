import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { verifyRatingToken } from "@/lib/rating";

export const dynamic = "force-dynamic";
export const metadata = { title: "Rate your support — YourBizz" };

async function submitRating(caseId: string, token: string, formData: FormData) {
  "use server";
  if (!verifyRatingToken(caseId, token)) redirect(`/rate/${caseId}?t=${token}&error=invalid`);
  const score = Number(formData.get("score"));
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    redirect(`/rate/${caseId}?t=${token}&error=invalid`);
  }
  const svc = await createServiceClient().catch(() => null);
  if (svc) {
    await svc.from("cases").update({ satisfaction_score: score })
      .eq("id", caseId).then(() => undefined, () => undefined);
  }
  redirect(`/rate/${caseId}?t=${token}&done=1`);
}

export default async function RatePage({
  params,
  searchParams,
}: {
  params: Promise<{ caseId: string }>;
  searchParams: Promise<{ t?: string; done?: string; error?: string }>;
}) {
  const { caseId } = await params;
  const query = await searchParams;
  const token = query.t ?? "";
  const valid = verifyRatingToken(caseId, token);
  let subject: string | null = null;
  if (valid) {
    try {
      const svc = await createServiceClient();
      const { data } = await svc.from("cases").select("subject")
        .eq("id", caseId).maybeSingle();
      subject = data?.subject ?? null;
    } catch { /* generic below */ }
  }

  return (
    <main className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-xl shadow-slate-900/5">
        {!valid ? (
          <>
            <h1 className="text-xl font-bold text-slate-900">This rating link is invalid</h1>
            <p className="mt-2 text-sm text-slate-500">Ask the business for a fresh link.</p>
          </>
        ) : query.done ? (
          <>
            <p className="text-3xl text-emerald-600">✓</p>
            <h1 className="mt-2 text-xl font-bold text-slate-900">Thanks for your feedback!</h1>
            <p className="mt-2 text-sm text-slate-500">It helps the team serve you better.</p>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold text-slate-900">How was our support?</h1>
            {subject && <p className="mt-1 text-sm text-slate-500">Ticket: {subject}</p>}
            <form action={submitRating.bind(null, caseId, token)} className="mt-6">
              <div className="flex justify-center gap-2" role="radiogroup" aria-label="Satisfaction score">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    name="score"
                    value={n}
                    aria-label={`${n} out of 5`}
                    className="h-12 w-12 rounded-full border border-slate-300 bg-white text-lg font-bold text-slate-700 transition hover:border-amber-400 hover:bg-amber-50 hover:text-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-400"
                  >
                    {n}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-slate-400">1 = poor · 5 = excellent</p>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
