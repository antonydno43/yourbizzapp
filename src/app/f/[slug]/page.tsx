import { createServiceClient } from "@/lib/supabase/server";
import { Logo } from "@/components/brand";
import { HoneypotFields } from "@/components/honeypot";
import { inputCls } from "@/components/ui";
import { submitWebForm } from "../actions";

export const dynamic = "force-dynamic";

export default async function PublicFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ sent?: string; error?: string }>;
}) {
  const { slug } = await params;
  const query = await searchParams;

  let form: { name: string; headline: string | null; is_active: boolean } | null = null;
  try {
    const svc = await createServiceClient();
    const { data } = await svc
      .from("web_forms")
      .select("name, headline, is_active")
      .eq("slug", slug)
      .maybeSingle();
    form = data;
  } catch {
    form = null;
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="anim-pop relative rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-8">
          {!form || !form.is_active ? (
            <div className="text-center">
              <h1 className="text-xl font-bold text-slate-900">This form is closed</h1>
              <p className="mt-2 text-sm text-slate-500">
                The link may be wrong, or the business has paused this form.
              </p>
            </div>
          ) : query.sent ? (
            <div className="text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-2xl text-emerald-600">✓</div>
              <h1 className="mt-4 text-xl font-bold text-slate-900">Thank you!</h1>
              <p className="mt-2 text-sm text-slate-500">
                Your enquiry has been received. The team will get back to you shortly.
              </p>
            </div>
          ) : (
            <>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {form.headline ?? form.name}
              </h1>
              <p className="mt-1 text-sm text-slate-500">
                Share your details and we will reach out shortly.
              </p>
              {query.error === "invalid" && (
                <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
                  Please add your name and a valid email or phone number.
                </p>
              )}
              <form action={submitWebForm.bind(null, slug)} className="relative mt-6 space-y-4">
                <HoneypotFields />
                <div>
                  <label htmlFor="f-name" className="mb-1.5 block text-sm font-medium text-slate-700">Your name *</label>
                  <input id="f-name" name="name" required maxLength={120} autoComplete="name" placeholder="Priya Sharma" className={inputCls} />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="f-email" className="mb-1.5 block text-sm font-medium text-slate-700">Email</label>
                    <input id="f-email" name="email" type="email" maxLength={254} autoComplete="email" placeholder="you@company.com" className={inputCls} />
                  </div>
                  <div>
                    <label htmlFor="f-phone" className="mb-1.5 block text-sm font-medium text-slate-700">Phone / WhatsApp</label>
                    <input id="f-phone" name="phone" type="tel" maxLength={20} autoComplete="tel" placeholder="+91…" className={inputCls} />
                  </div>
                </div>
                <div>
                  <label htmlFor="f-company" className="mb-1.5 block text-sm font-medium text-slate-700">Company</label>
                  <input id="f-company" name="company" maxLength={120} autoComplete="organization" placeholder="Acme Traders" className={inputCls} />
                </div>
                <div>
                  <label htmlFor="f-message" className="mb-1.5 block text-sm font-medium text-slate-700">How can we help?</label>
                  <textarea id="f-message" name="message" rows={4} maxLength={1000} placeholder="Tell us what you need…" className={inputCls} />
                </div>
                <button type="submit" className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700">
                  Send enquiry
                </button>
                <p className="text-center text-xs text-slate-400">
                  Protected by anti-spam checks. Your details go only to this business.
                </p>
              </form>
            </>
          )}
        </div>
        <p className="mt-4 text-center text-xs text-slate-400">Powered by YourBizz</p>
      </div>
    </div>
  );
}
