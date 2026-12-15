import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { updateOrgName, updateProfile } from "../actions";
import { deleteWorkspace, seedDefaultPipeline } from "../suite-actions";
import { createCustomField, deleteCustomField } from "../growth-actions";
import { SubmitButton } from "@/components/submit-button";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: profile }, { data: audit }, { data: stages }, { data: customFields }] = await Promise.all([
    supabase.from("profiles").select("full_name, email").eq("id", org.userId).maybeSingle(),
    supabase.from("audit_events").select("*").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(50),
    supabase.from("deal_stages").select("name, position, probability_default, is_closed_won, is_closed_lost").eq("org_id", org.orgId).order("position"),
    supabase.from("custom_fields").select("id, entity, label, field_type").eq("org_id", org.orgId).order("entity").order("label"),
  ]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Settings" sub="Workspace, profile, pipeline and audit trail." />
      {params.error && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Workspace</h2>
          <form action={updateOrgName} className="mt-4 space-y-3">
            <Field label="Workspace name">
              <input name="name" required defaultValue={org.orgName} className={inputCls} />
            </Field>
            <p className="text-xs text-slate-400">Plan: {org.plan} · Role: {org.role}</p>
            <button disabled={org.role !== "owner"} className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
              Save workspace
            </button>
            {org.role !== "owner" && <p className="text-xs text-amber-600">Only the owner can rename the workspace.</p>}
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">My profile</h2>
          <form action={updateProfile} className="mt-4 space-y-3">
            <Field label="Full name">
              <input name="full_name" defaultValue={profile?.full_name ?? ""} className={inputCls} />
            </Field>
            <Field label="Email">
              <input value={profile?.email ?? ""} disabled className={`${inputCls} opacity-60`} />
            </Field>
            <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save profile</button>
          </form>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Sales pipeline stages</h2>
        <p className="mt-1 text-xs text-slate-500">Stages are set at workspace creation — the kanban reads these rows live.</p>
        {(stages ?? []).length === 0 && (
          <form action={seedDefaultPipeline} className="mt-3">
            <SubmitButton
              pendingText="Creating pipeline…"
              className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Create default pipeline
            </SubmitButton>
          </form>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {(stages ?? []).map((s) => (
            <span key={s.name} className="rounded-full bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800">
              {s.name} · {s.probability_default}%
              {s.is_closed_won ? " · won" : s.is_closed_lost ? " · lost" : ""}
            </span>
          ))}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Custom fields</h2>
        <p className="mt-1 text-xs text-slate-500">
          Add your own fields to leads, contacts, accounts and deals — they appear on each record.
        </p>
        {(customFields ?? []).length > 0 && (
          <ul className="mt-3 space-y-2">
            {(customFields ?? []).map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5 text-sm">
                <span><b>{f.label}</b> <span className="text-slate-400">· {f.entity} · {f.field_type}</span></span>
                <form action={deleteCustomField.bind(null, f.id)}>
                  <button className="text-xs font-semibold text-red-600 hover:text-red-800">Delete</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form action={createCustomField} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Record type">
            <select name="entity" className={inputCls} defaultValue="lead">
              <option value="lead">Lead</option>
              <option value="contact">Contact</option>
              <option value="account">Account</option>
              <option value="deal">Deal</option>
            </select>
          </Field>
          <Field label="Field label">
            <input name="label" required placeholder="GST number / Territory / …" className={inputCls} />
          </Field>
          <Field label="Type">
            <select name="field_type" className={inputCls} defaultValue="text">
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="select">Dropdown</option>
              <option value="date">Date</option>
              <option value="checkbox">Checkbox</option>
            </select>
          </Field>
          <Field label="Dropdown options (comma separated)">
            <input name="options" placeholder="North, South, East, West" className={inputCls} />
          </Field>
          <div className="sm:col-span-2">
            <SubmitButton pendingText="Adding…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Add custom field
            </SubmitButton>
          </div>
        </form>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Audit trail</h2>
        <p className="mt-1 text-xs text-slate-500">Append-only: nobody in the workspace can edit or delete these entries.</p>
        {(audit ?? []).length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No audit entries yet.</p>
        ) : (
          <ul className="mt-4 space-y-2">
            {(audit ?? []).map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-4 rounded-xl bg-slate-50 px-4 py-2.5 text-sm">
                <span>
                  <Badge tone="slate">{a.action}</Badge>
                  <span className="ml-2 text-slate-600">{a.target_type}</span>
                </span>
                <span className="shrink-0 text-xs text-slate-400">{fmtDateTime(a.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {org.role === "owner" && (
        <Card className="border-red-200 p-5">
          <h2 className="font-semibold text-red-700">Delete this workspace</h2>
          <p className="mt-1 text-sm text-slate-600">
            Permanently deletes <b>{org.orgName}</b> and everything in it —
            leads, invoices, tickets, projects, all of it. Use this to remove
            duplicate or test workspaces. This cannot be undone.
          </p>
          <form action={deleteWorkspace} className="mt-4 flex flex-wrap gap-2">
            <input
              name="confirm_name"
              required
              placeholder={`Type ${org.orgName} to confirm`}
              aria-label="Type the workspace name to confirm deletion"
              className={`${inputCls} min-w-56 flex-1`}
            />
            <SubmitButton
              pendingText="Deleting…"
              className="rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700"
            >
              Delete workspace
            </SubmitButton>
          </form>
        </Card>
      )}
    </div>
  );
}