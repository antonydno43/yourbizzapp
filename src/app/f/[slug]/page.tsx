import { createServiceClient } from "@/lib/supabase/server";
import { Logo } from "@/components/brand";
import { HoneypotFields } from "@/components/honeypot";
import { PublicFormFields } from "@/components/public-form-fields";
import { DynamicFormFields } from "@/components/dynamic-form-fields";
import type { FormField } from "@/lib/form-fields";
import { submitWebForm } from "../actions";

export const dynamic = "force-dynamic";

export default async function PublicFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ sent?: string; error?: string; utm_source?: string; utm_campaign?: string }>;
}) {
  const { slug } = await params;
  const query = await searchParams;

  let form: {
    name: string; headline: string | null; is_active: boolean;
    success_message?: string | null; redirect_url?: string | null; multi_step?: boolean;
    closes_at?: string | null;
  } | null = null;
  try {
    const svc = await createServiceClient();
    const { data, error } = await svc
      .from("web_forms")
      .select("name, headline, is_active, success_message, redirect_url, multi_step, landing_headline, landing_benefits, fields, display_mode, submit_label, closes_at")
      .eq("slug", slug)
      .maybeSingle();
    if (error) {
      const retry = await svc.from("web_forms")
        .select("name, headline, is_active").eq("slug", slug).maybeSingle();
      form = retry.data;
    } else {
      form = data;
    }
  } catch {
    form = null;
  }
  if (form && form.is_active && !query.sent) {
    try {
      const svc = await createServiceClient();
      const { data: row } = await svc.from("web_forms")
        .select("view_count").eq("slug", slug).maybeSingle();
      if (row) {
        await svc.from("web_forms")
          .update({ view_count: (row.view_count ?? 0) + 1 }).eq("slug", slug);
      }
    } catch { /* view counting is best-effort */ }
  }
  if (query.sent && form?.redirect_url?.startsWith("https://")) {
    const { redirect } = await import("next/navigation");
    redirect(form.redirect_url);
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className={`w-full ${Array.isArray((form as { fields?: unknown })?.fields) &&
        ((form as { fields?: unknown[] }).fields?.length ?? 0) > 0 ? "max-w-2xl" : "max-w-md"}`}>
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="anim-pop relative rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-8">
          {!form || !form.is_active || query.error === "closed" ||
            (form.closes_at && new Date(form.closes_at).getTime() < Date.now()) ? (
            <div className="text-center">
              <h1 className="text-xl font-bold text-slate-900">This form is closed</h1>
              <p className="mt-2 text-sm text-slate-500">
                The link may be wrong, or the business has paused this form.
                Please contact the business directly.
              </p>
            </div>
          ) : query.error === "unavailable" ? (
            <div className="text-center">
              <h1 className="text-xl font-bold text-slate-900">Temporarily unavailable</h1>
              <p className="mt-2 text-sm text-slate-500">
                We could not load this form just now. Please try again in a few minutes.
              </p>
            </div>
          ) : query.sent ? (
            <div className="text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-2xl text-emerald-600">✓</div>
              <h1 className="mt-4 text-xl font-bold text-slate-900">Thank you!</h1>
              <p className="mt-2 text-sm text-slate-500">
                {form.success_message ??
                  "Your enquiry has been received. The team will get back to you shortly."}
              </p>
            </div>
          ) : (
            <>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {(form as { landing_headline?: string | null }).landing_headline ?? form.headline ?? form.name}
              </h1>
              {(form as { landing_benefits?: string | null }).landing_benefits && (
                <ul className="mt-3 space-y-1 text-sm text-slate-600">
                  {String((form as { landing_benefits?: string }).landing_benefits)
                    .split(",").map((b) => b.trim()).filter(Boolean)
                    .map((b) => <li key={b}>✓ {b}</li>)}
                </ul>
              )}
              <p className="mt-1 text-sm text-slate-500">
                Share your details and we will reach out shortly.
              </p>
              {query.error && query.error !== "invalid" && (
                <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
                  Something went wrong sending your details — please check them and try again.
                </p>
              )}
              {query.error === "invalid" && (
                <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
                  Please add your name and a valid email or phone number.
                </p>
              )}
              <form action={submitWebForm.bind(null, slug)} className="relative mt-6 space-y-4">
                <HoneypotFields />
                <input type="hidden" name="utm_source" value={query.utm_source ?? ""} />
                <input type="hidden" name="utm_campaign" value={query.utm_campaign ?? ""} />
                {Array.isArray((form as { fields?: unknown }).fields) &&
                ((form as { fields?: unknown[] }).fields?.length ?? 0) > 0 ? (
                  <DynamicFormFields
                    fields={(form as unknown as { fields: FormField[] }).fields}
                    mode={(form as { display_mode?: string }).display_mode ?? "classic"}
                    submitLabel={(form as { submit_label?: string | null }).submit_label}
                  />
                ) : (
                  <PublicFormFields multiStep={!!form.multi_step} />
                )}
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
