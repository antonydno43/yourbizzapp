import { createServiceClient } from "@/lib/supabase/server";
import { HoneypotFields } from "@/components/honeypot";
import { inputCls } from "@/components/ui";
import { DynamicFormFields } from "@/components/dynamic-form-fields";
import type { FormField } from "@/lib/form-fields";
import { submitWebForm } from "@/app/f/actions";
import { parsePrefill } from "@/lib/forms/schema";

export const dynamic = "force-dynamic";

/**
 * Website chat/enquiry widget — embed with an iframe pointing here.
 * Reuses the exact same defended form pipeline (honeypot, timing,
 * rate limit, lead creation, notifications, webhooks) as /f/[slug],
 * presented as a compact chat card.
 */
export default async function WidgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ sent?: string; error?: string; [key: string]: string | string[] | undefined }>;
}) {
  const { slug } = await params;
  const query = await searchParams;

  let form: { name: string; headline: string | null; is_active: boolean; status?: string; fields?: unknown; display_mode?: string; submit_label?: string | null } | null = null;
  try {
    const svc = await createServiceClient();
    let { data } = await svc
      .from("web_forms")
      .select("name, headline, is_active, status, fields, display_mode, submit_label")
      .eq("slug", slug)
      .maybeSingle();
    if (!data) {
      ({ data } = await svc.from("web_forms")
        .select("name, headline, is_active, fields, display_mode, submit_label").eq("slug", slug).maybeSingle() as { data: typeof data });
    }
    if (!data) {
      ({ data } = await svc.from("web_forms")
        .select("name, headline, is_active").eq("slug", slug).maybeSingle() as { data: typeof data });
    }
    form = data;
  } catch {
    form = null;
  }

  return (
    <div className="flex min-h-full items-end justify-end bg-transparent p-3 sm:p-4">
      <div className="w-full max-w-sm overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/10">
        <div className="bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-4 text-white">
          <p className="font-bold">{form?.headline ?? form?.name ?? "Chat with us"}</p>
          <p className="text-xs text-indigo-100">We usually reply within a few hours.</p>
        </div>
        <div className="p-5">
          {!form || !form.is_active || (form.status != null && form.status !== "published") ? (
            <p className="text-sm text-slate-500">This chat is currently closed.</p>
          ) : query.sent ? (
            <div className="py-4 text-center">
              <p className="text-2xl text-emerald-600">✓</p>
              <p className="mt-1 font-semibold text-slate-900">Message received!</p>
              <p className="text-sm text-slate-500">The team will get back to you shortly.</p>
            </div>
          ) : (
            <form action={submitWebForm.bind(null, slug)} className="relative space-y-3">
              <HoneypotFields />
              <input type="hidden" name="return_to" value="widget" />
              {query.error && (
                <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700">
                  {query.error === "file"
                    ? "Your file could not be uploaded — attach a PDF, image or document up to 4 MB and try again."
                    : "Please add your name and a valid email or phone number."}
                </p>
              )}
              {Array.isArray(form.fields) && form.fields.length > 0 ? (
                <DynamicFormFields
                  fields={form.fields as FormField[]}
                  mode={form.display_mode ?? "classic"}
                  submitLabel={form.submit_label ?? "Send message"}
                  initialAnswers={parsePrefill(query, form.fields as FormField[])}
                  startSlug={slug}
                />
              ) : (
                <>
                  <input name="name" required maxLength={120} placeholder="Your name *" autoComplete="name" className={inputCls} />
                  <input name="phone" type="tel" maxLength={20} placeholder="Phone / WhatsApp" autoComplete="tel" className={inputCls} />
                  <input name="email" type="email" maxLength={254} placeholder="Email" autoComplete="email" className={inputCls} />
                  <textarea name="message" rows={3} maxLength={1000} placeholder="How can we help?" className={inputCls} />
                  <button type="submit" className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                    Send message
                  </button>
                </>
              )}
            </form>
          )}
          <p className="mt-3 text-center text-[11px] text-slate-400">Powered by YourBizz</p>
        </div>
      </div>
    </div>
  );
}
