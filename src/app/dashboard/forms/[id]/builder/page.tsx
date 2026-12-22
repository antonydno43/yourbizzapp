import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { FormBuilder } from "@/components/form-builder";
import { CreatedBanner } from "@/components/created-banner";
import { saveFormBuilder } from "../../../batch5-actions";
import {
  publishFormAction, restoreFormVersionAction, saveFormSettingsAction,
} from "../../actions";
import {
  draftFieldsOf, draftSettingsOf, formStatusOf, hasUnpublishedChanges,
  listFormVersions, type WebFormRow,
} from "@/lib/forms/publish";
import { mappingSummary } from "@/lib/forms/schema";
import { pagesEmbeddingForm } from "@/lib/cross-app-embeds";
import { loadEmbedPages } from "@/lib/cross-app-embeds-server";
import { validateFormSchema } from "@/lib/forms/validate";

export default async function FormBuilderPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string; created?: string; undo?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: formRow } = await supabase.from("web_forms")
    .select("*")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!formRow) redirect("/dashboard/forms");
  const form = formRow as WebFormRow;
  const fields = draftFieldsOf(form);
  const settings = draftSettingsOf(form);
  const status = formStatusOf(form);
  const unpublished = hasUnpublishedChanges(form);
  const issues = validateFormSchema(fields, settings);
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const versionsResult = await listFormVersions(supabase, org.orgId, id);
  // Pages embedding THIS form record (live or draft) — publishing
  // here updates those pages; there is no page-side copy to drift.
  const embeddedOn = pagesEmbeddingForm(
    await loadEmbedPages(supabase, org.orgId), form.slug);
  const versions = versionsResult.ok ? versionsResult.data : [];
  const manager = canManage(org.role);
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  const defaultEnding = settings.endings.find((e) => !e.whenField);
  const condEnding = settings.endings.find((e) => e.whenField);
  const consentFields = fields.filter((f) => f.type === "consent" || f.type === "terms");

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader
        title={`Build: ${form.name}`}
        sub="40 field types, conditional logic, calculations, signature, card mode. Saves go to the draft — Publish updates the public link and snapshots a version."
        action={
          <div className="flex flex-wrap gap-2">
            <Link href={`/dashboard/forms/${form.id}/responses`}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Responses
            </Link>
            {status === "published" && form.is_active && (
              <a href={`${appUrl}/f/${form.slug}`} target="_blank" rel="noreferrer"
                className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Open live form ↗
              </a>
            )}
            {manager && status !== "archived" && (
              <form action={publishFormAction}>
                <input type="hidden" name="form_id" value={form.id} />
                <button className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">
                  {status === "draft" ? "Approve & publish" : "Publish draft changes"}
                </button>
              </form>
            )}
          </div>
        }
      />
      <DoneErrorBanner done={query.done} error={query.error} />
      {query.created === "1" && (
        <CreatedBanner kind="form" undoActionId={query.undo} listHref="/dashboard/forms" />
      )}

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={status === "published" ? (form.is_active ? "green" : "slate") : status === "draft" ? "amber" : "slate"}>
            {status === "published" ? (form.is_active ? "live" : "published · paused") : status}
          </Badge>
          {unpublished && <Badge tone="amber">unpublished draft changes</Badge>}
          {versions[0] && <Badge tone="indigo">latest version v{versions[0].version_number}</Badge>}
          <span className="text-slate-500">
            {status === "draft"
              ? "This form is not public yet. Preview it below, then Approve & publish."
              : unpublished
                ? "The public link still shows the published version until you publish the draft."
                : "Draft and live form match."}
          </span>
        </div>
        {(errors.length > 0 || warnings.length > 0) && fields.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {errors.map((i) => (
              <li key={i.code + i.message} className="rounded-lg bg-red-50 px-3 py-2 text-red-800">
                ✕ {i.message}
              </li>
            ))}
            {warnings.map((i) => (
              <li key={i.code + i.message} className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
                ⚠ {i.message}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-4">
        <h3 className="font-semibold text-slate-900">Embedded on pages</h3>
        {embeddedOn.length ? (
          <>
            <p className="mt-1 text-sm text-slate-500">
              These Pages sections show this exact form. Publish changes
              here and they update there — or quick-edit from the page
              editor; both edit the same record.
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {embeddedOn.map((pg) => (
                <li key={pg.id} className="flex flex-wrap items-center gap-2">
                  <Link href={pg.editorHref}
                    className="font-semibold text-emerald-800 underline">
                    {pg.title} — edit page →
                  </Link>
                  <Badge tone={pg.live ? "green" : "amber"}>
                    {pg.live ? "live on page" : "in page draft"}
                  </Badge>
                  {pg.isPublished && pg.slug && (
                    <a href={`/p/${org.orgSlug}/${pg.slug}`} target="_blank" rel="noreferrer"
                      className="text-slate-500 underline">View live page ↗</a>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-1 text-sm text-slate-500">
            Not embedded yet. In{" "}
            <Link href="/dashboard/pages" className="font-semibold text-emerald-800 underline">
              Pages</Link>, select a form section and connect “{form.name}” —
            the section will reference this record, not a copy.
          </p>
        )}
      </Card>

      <FormBuilder
        formId={form.id}
        initialFields={fields}
        initialMode={settings.displayMode ?? form.display_mode ?? "classic"}
        saveAction={saveFormBuilder}
      />

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="font-semibold text-slate-900">CRM mapping, dedupe & consent</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600">
            {mappingSummary(fields, settings.crmMapping).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {manager && (
            <form action={saveFormSettingsAction} className="mt-4 grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="form_id" value={form.id} />
              <Field label="Submissions create / update">
                <select name="mapping_target" defaultValue={settings.crmMapping.target} className={inputCls}>
                  <option value="lead">CRM Lead</option>
                  <option value="contact">CRM Contact</option>
                  <option value="ticket">Desk ticket</option>
                  <option value="subscriber">Campaign subscriber (consent required)</option>
                  <option value="booking">Booking (appointment)</option>
                </select>
              </Field>
              <fieldset className="text-sm text-slate-700">
                <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Duplicate detection
                </legend>
                <label className="mr-3 flex items-center gap-1.5">
                  <input type="checkbox" name="dedupe_email" defaultChecked={settings.crmMapping.dedupeBy.includes("email")} className="h-4 w-4 rounded" />
                  Match by email
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" name="dedupe_phone" defaultChecked={settings.crmMapping.dedupeBy.includes("phone")} className="h-4 w-4 rounded" />
                  Match by phone
                </label>
              </fieldset>
              <Field label="When a duplicate is found">
                <select name="on_duplicate" defaultValue={settings.crmMapping.onDuplicate} className={inputCls}>
                  <option value="update">Update existing record (fill blanks)</option>
                  <option value="review">Hold for review (nothing created)</option>
                  <option value="create">Create a new record anyway (leads)</option>
                </select>
              </Field>
              <Field label="Consent field">
                <select name="consent_field_id" defaultValue={settings.crmMapping.consentFieldId ?? ""} className={inputCls}>
                  <option value="">First consent/terms field (auto)</option>
                  {consentFields.map((f) => (
                    <option key={f.id} value={f.id}>{f.label}</option>
                  ))}
                </select>
              </Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
                <input type="checkbox" name="require_consent" defaultChecked={settings.crmMapping.requireConsent} className="h-4 w-4 rounded" />
                Require consent before creating anything
              </label>
              <div className="sm:col-span-2 border-t border-slate-100 pt-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Thank-you endings</p>
              </div>
              <Field label="Default ending title">
                <input name="ending_default_title" defaultValue={defaultEnding?.title ?? "Thank you!"} maxLength={120} className={inputCls} />
              </Field>
              <Field label="Default ending message">
                <input name="ending_default_message" defaultValue={defaultEnding?.message ?? ""} maxLength={500} placeholder="We will get back to you shortly." className={inputCls} />
              </Field>
              <Field label="Conditional ending — when field">
                <select name="ending_when_field" defaultValue={condEnding?.whenField ?? ""} className={inputCls}>
                  <option value="">No conditional ending</option>
                  {fields.filter((f) => f.type !== "heading" && f.type !== "divider" && f.type !== "page_break")
                    .map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </Field>
              <Field label="…equals (blank = any answer)">
                <input name="ending_when_equals" defaultValue={condEnding?.whenEquals ?? ""} maxLength={200} className={inputCls} />
              </Field>
              <Field label="Conditional ending title">
                <input name="ending_cond_title" defaultValue={condEnding?.title ?? ""} maxLength={120} placeholder="Priority enquiry" className={inputCls} />
              </Field>
              <Field label="Conditional ending message">
                <input name="ending_cond_message" defaultValue={condEnding?.message ?? ""} maxLength={500} placeholder="Our sales team will call you today." className={inputCls} />
              </Field>
              <Field label="…or redirect to (https)">
                <input name="ending_cond_redirect" type="url" defaultValue={condEnding?.redirectUrl ?? ""} placeholder="https://yourwebsite.com/vip-thanks" className={inputCls} />
              </Field>
              <div className="self-end">
                <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Save mapping & endings to draft
                </button>
              </div>
            </form>
          )}
        </Card>

        <Card className="p-5">
          <h3 className="font-semibold text-slate-900">Version history</h3>
          <p className="mt-1 text-sm text-slate-500">
            Every publish snapshots an immutable version. Submissions are
            stored against the version they answered. Restoring copies a
            version into the draft — it never changes the live form directly.
          </p>
          {versions.length ? (
            <ol className="mt-3 space-y-3">
              {versions.map((v) => (
                <li key={v.id} className="border-l-2 border-slate-200 pl-3 text-sm">
                  <p className="font-medium text-slate-800">
                    v{v.version_number}
                    {form.published_version_id === v.id && <> <Badge tone="green">live</Badge></>}
                  </p>
                  <p className="text-slate-500">{v.change_summary ?? "Published"}</p>
                  <p className="text-xs text-slate-400">
                    {new Date(v.published_at ?? v.created_at).toLocaleString("en-IN")} ·{" "}
                    {Array.isArray((v.snapshot as { fields?: unknown[] }).fields)
                      ? `${(v.snapshot as { fields: unknown[] }).fields.length} fields`
                      : ""}
                  </p>
                  {manager && (
                    <form action={restoreFormVersionAction} className="mt-1">
                      <input type="hidden" name="form_id" value={form.id} />
                      <input type="hidden" name="version_id" value={v.id} />
                      <button className="text-xs font-medium text-emerald-800 underline">
                        Restore into draft
                      </button>
                    </form>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-3 text-sm text-slate-500">
              {versionsResult.ok
                ? "No versions yet — the first publish creates v1."
                : versionsResult.error}
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
