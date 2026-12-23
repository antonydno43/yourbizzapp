import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { planById } from "@/lib/plans";
import { UrbisPanel } from "@/components/urbis";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { createWebForm, toggleWebForm } from "../suite-actions";
import { publishFormAction, archiveFormAction } from "./actions";
import { formStatusOf, hasUnpublishedChanges, type WebFormRow } from "@/lib/forms/publish";
import { formAnalytics } from "@/lib/forms/schema";
import { updateFormOptions } from "../batch-actions";
import { SubmitButton } from "@/components/submit-button";
import { appBaseUrl } from "@/lib/app-url";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy } from "@/lib/list-enhance";

export default async function FormsPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; q?: string; status?: string; sort?: string }>;
}) {
  const query = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: forms }, { data: submissions }] = await Promise.all([
    supabase.from("web_forms").select("*").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(100),
    supabase.from("form_submissions").select("*").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(20),
  ]);
  const list = forms ?? [];
  const formState = (f: (typeof list)[number]) => {
    const st = formStatusOf(f as WebFormRow);
    if (st === "published") return f.is_active ? "live" : "paused";
    return st; // draft | archived
  };
  const stateCounts = countBy(list, formState);
  const filteredForms = sortBy(
    filterByQuery(list, query.q ?? "", (f) => [f.name, f.headline, f.slug])
      .filter((f) => !query.status || formState(f) === query.status),
    (f) => (query.sort === "name" ? f.name : f.created_at),
    query.sort === "name" ? "asc" : "desc",
  );
  const subs = submissions ?? [];
  // Funnel completions = ALL submissions per form (exact head counts),
  // not just the latest 20 rows shown in Recent submissions.
  const completionCounts = new Map<string, number>();
  await Promise.all(list.map(async (f) => {
    const { count } = await supabase.from("form_submissions")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.orgId).eq("form_id", f.id)
      .then((r) => r, () => ({ count: null }));
    completionCounts.set(f.id, count ?? 0);
  }));
  const limit = planById(org.effectivePlan).forms;
  const manager = canManage(org.role);
  const appUrl = await appBaseUrl();

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Forms"
        sub="Public web-to-lead forms with draft → preview → publish, versioning, and explicit CRM mapping with dedupe. Spam bots are stopped by honeypot, timing and rate-limit checks."
        action={<Badge tone="indigo">{list.length} / {limit} forms</Badge>}
      />
      <DoneErrorBanner done={query.done} error={query.error} />
      <UrbisPanel compact />

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New form</h2>
        {manager ? (
          <form action={createWebForm} className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Form name"><input name="name" required placeholder="Website enquiry" maxLength={80} className={inputCls} /></Field>
            <Field label="Headline shown to visitors"><input name="headline" placeholder="Get a free quote in 24 hours" maxLength={160} className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto">
                Create draft form
              </button>
              <p className="mt-2 text-xs text-slate-400">
                Starts as a draft — build it, preview, then Publish. Then share the public link on your website, Instagram bio or WhatsApp status.
              </p>
            </div>
          </form>
        ) : (
          <p className="mt-3 text-sm text-slate-500">Only owners, admins and managers can create forms.</p>
        )}
      </Card>

      {list.length > 0 && (
        <ListToolbar action="/dashboard/forms" q={query.q} placeholder="Search forms by name, headline or link…"
          filters={[{ name: "status", label: "Status", value: query.status, options: ["live", "paused", "draft", "archived"].filter((s) => stateCounts.has(s)).map((s) => ({ value: s, label: `${s} (${stateCounts.get(s)})` })) }]}
          sort={{ value: query.sort, options: [{ value: "", label: "newest first" }, { value: "name", label: "name A–Z" }] }}
          resultCount={filteredForms.length} totalCount={list.length} noun="forms" />
      )}
      {list.length === 0 ? (
        <Card><EmptyState icon="edit" title="No forms yet" sub="Create a form and share its link — submissions land in Leads automatically, scored and ready to follow up." /></Card>
      ) : filteredForms.length === 0 ? (
        <NoResults noun="forms" clearHref="/dashboard/forms" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {filteredForms.map((f) => (
            <Card key={f.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate font-bold text-slate-900">{f.name}</h3>
                  {f.headline && <p className="mt-0.5 truncate text-sm text-slate-500">{f.headline}</p>}
                </div>
                {(() => { const st = formStatusOf(f as WebFormRow); return (
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <Badge tone={st === "published" ? (f.is_active ? "green" : "slate") : st === "draft" ? "amber" : "slate"}>
                      {st === "published" ? (f.is_active ? "live" : "published · paused") : st}
                    </Badge>
                    {hasUnpublishedChanges(f as WebFormRow) && <Badge tone="amber">unpublished changes</Badge>}
                  </span> ); })()}
              </div>
              <p className="mt-3 break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600">
                /f/{f.slug}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link href={`/dashboard/forms/${f.id}/builder`} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                  🛠 Build form
                </Link>
                <Link href={`/dashboard/forms/${f.id}/responses`} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                  Responses
                </Link>
                {formStatusOf(f as WebFormRow) === "published" && f.is_active && (
                  <Link href={`/f/${f.slug}`} target="_blank" className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                    Open public form
                  </Link>
                )}
                {manager && formStatusOf(f as WebFormRow) !== "archived" &&
                  (formStatusOf(f as WebFormRow) === "draft" || hasUnpublishedChanges(f as WebFormRow)) && (
                  <form action={publishFormAction}>
                    <input type="hidden" name="form_id" value={f.id} />
                    <input type="hidden" name="return_to" value="/dashboard/forms" />
                    <button className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800">
                      {formStatusOf(f as WebFormRow) === "draft" ? "Approve & publish" : "Publish changes"}
                    </button>
                  </form>
                )}
                {manager && formStatusOf(f as WebFormRow) === "published" && (
                  <form action={toggleWebForm.bind(null, f.id, !f.is_active)}>
                    <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      {f.is_active ? "Pause" : "Resume"}
                    </button>
                  </form>
                )}
                {manager && (
                  <form action={archiveFormAction}>
                    <input type="hidden" name="form_id" value={f.id} />
                    <input type="hidden" name="archived" value={formStatusOf(f as WebFormRow) === "archived" ? "0" : "1"} />
                    <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      {formStatusOf(f as WebFormRow) === "archived" ? "Unarchive" : "Archive"}
                    </button>
                  </form>
                )}
              </div>
              <details className="mt-4">
                <summary className="cursor-pointer text-xs font-semibold text-indigo-700">
                  Embed on your website / QR code for your shop counter
                </summary>
                <div className="mt-3 flex flex-wrap items-start gap-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(`${appUrl}/f/${f.slug}`)}`}
                    alt={`QR code for ${f.name}`}
                    width={140}
                    height={140}
                    className="rounded-xl border border-slate-200"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-slate-500">Paste this where the form should appear:</p>
                    <pre className="mt-1 overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">{`<iframe src="${appUrl}/f/${f.slug}" width="100%" height="640" style="border:0;border-radius:16px" loading="lazy"></iframe>`}</pre>
                    <p className="mt-2 text-xs text-slate-500">
                      Print the QR code for your counter — customers scan, enquire, and land in your CRM as leads.
                    </p>
                    <p className="mt-3 text-xs text-slate-500">Or add the chat widget to any page:</p>
                    <pre className="mt-1 overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">{`<iframe src="${appUrl}/widget/${f.slug}" style="position:fixed;bottom:0;right:0;width:380px;height:560px;border:0;z-index:9999" loading="lazy"></iframe>`}</pre>
                  </div>
                </div>
              </details>
            </Card>
          ))}
        </div>
      )}

      {subs.length > 0 && (
        <Card className="overflow-hidden">
          <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Recent submissions</h2>
          <div className="divide-y divide-slate-100">
            {subs.map((s) => (
              <div key={s.id} className="px-5 py-3">
                <p className="text-sm font-medium text-slate-900">
                  {s.name ?? "Visitor"}{s.company ? ` · ${s.company}` : ""}
                </p>
                <p className="truncate text-xs text-slate-500">
                  {[s.email, s.phone, s.message].filter(Boolean).join(" · ")} · {fmtDateTime(s.created_at)}
                </p>
              </div>
            ))}
          </div>
        </Card>
      )}

      {manager && list.length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Form success options</h2>
          <p className="mt-1 text-sm text-slate-500">
            Custom thank-you message, redirect after submit, and two-step mode for higher completion.
          </p>
          <form action={updateFormOptions} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Form">
              <select name="form_id" className={inputCls}>
                {list.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </Field>
            <Field label="Redirect URL after submit (https, optional)">
              <input name="redirect_url" type="url" placeholder="https://yourwebsite.com/thanks" className={inputCls} />
            </Field>
            <Field label="Lead magnet download URL (https, auto-emailed)">
              <input name="lead_magnet_url" type="url" placeholder="https://…/brochure.pdf" className={inputCls} />
            </Field>
            <Field label="Landing headline">
              <input name="landing_headline" placeholder="Get 20% off your first order" className={inputCls} />
            </Field>
            <Field label="Landing benefits (one per line)">
              <input name="landing_benefits" placeholder="Free delivery, COD available" className={inputCls} />
            </Field>
            <Field label="Thank-you message">
              <input name="success_message" maxLength={300} placeholder="Thanks! We reply within 2 working hours." className={inputCls} />
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
              <input type="checkbox" name="multi_step" className="h-4 w-4 rounded" />
              Two-step form
            </label>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Save form options
              </SubmitButton>
            </div>
          </form>
        </Card>
      )}

      {list.length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Form conversion</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {list.map((f) => {
              const views = (f as { view_count?: number }).view_count ?? 0;
              const starts = (f as { start_count?: number }).start_count ?? 0;
              const count = completionCounts.get(f.id) ?? 0;
              const funnel = formAnalytics({ views, starts, completions: count });
              return (
                <li key={f.id} className="flex flex-wrap justify-between gap-2 py-2.5">
                  <span className="font-medium text-slate-800">{f.name}</span>
                  <span className="text-slate-500">
                    {views} views · {starts} starts · {count} submissions
                    {funnel.conversionRate !== null && <> · <b className="text-indigo-700">{funnel.conversionRate}% view→submit</b></>}
                    {funnel.completionRate !== null && <> · {funnel.completionRate}% start→submit</>}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}