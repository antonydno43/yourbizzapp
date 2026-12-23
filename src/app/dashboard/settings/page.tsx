import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { ApiKeyFlash } from "@/components/api-key-flash";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { updateOrgName, updateProfile } from "../actions";
import { deleteWorkspace, seedDefaultPipeline } from "../suite-actions";
import { createCustomField, deleteCustomField } from "../growth-actions";
import { SubmitButton } from "@/components/submit-button";
import { createApiKey, revokeApiKey, createOutboundWebhook, deleteOutboundWebhook, setLocale } from "../phase-actions";
import { updateBranding, createPortalLink, createAssignmentRule, deleteAssignmentRule } from "../phase2-actions";
import { saveUserPrefs, archiveOldRecords } from "../phase3-actions";
import { MfaCard } from "@/components/mfa-card";
import { updateCustomDomain } from "../batch-actions";
import { updateSecuritySettings } from "../batch2-actions";
import { updatePlatformSettings, addTestimonial } from "../batch3-actions";
import { saveSignature, addIncident } from "../batch4-actions";
import { EmbeddedOnPages } from "@/components/embedded-on-pages";
import { EMBED_SOURCES } from "@/lib/cross-app-embeds";
import { saveFieldPermissions, saveScoringSettings } from "../crm-depth-actions";
import {
  CRM_FIELD_CATALOG, FIELD_RULE_ROLES, resolveFieldAccess, type CrmEntity,
} from "@/lib/crm-depth";
import { loadScoringWeights } from "@/lib/crm-permissions";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; portal_token?: string; portal_email?: string; done?: string; audit_q?: string }>;
}) {
  const params = await searchParams;
  // Show-once API key flash (httpOnly cookie set by createApiKey;
  // the plaintext never travels in a URL).
  const newApiKey = (await cookies()).get("yourbizz_new_api_key")?.value || null;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: profile }, { data: audit }, { data: stages }, { data: customFields }, { data: apiKeys }, { data: webhooks }, { data: orgRow }, { data: assignmentRules }, { data: members }] = await Promise.all([
    supabase.from("profiles").select("full_name, email").eq("id", org.userId).maybeSingle(),
    supabase.from("audit_events").select("*").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(200),
    supabase.from("deal_stages").select("name, position, probability_default, is_closed_won, is_closed_lost").eq("org_id", org.orgId).order("position"),
    supabase.from("custom_fields").select("id, entity, label, field_type").eq("org_id", org.orgId).order("entity").order("label"),
      supabase.from("api_keys").select("id, name, prefix, last_used_at, revoked_at, created_at").eq("org_id", org.orgId).order("created_at", { ascending: false }),
    supabase.from("outbound_webhooks").select("id, url, event, active").eq("org_id", org.orgId).order("created_at", { ascending: false }),
      supabase.from("organizations").select("brand_color, logo_url, custom_brand_name, currency").eq("id", org.orgId).maybeSingle(),
    supabase.from("assignment_rules").select("id, source, assignee_id, active").eq("org_id", org.orgId).order("created_at"),
    supabase.from("organization_members").select("profile_id, profiles(full_name, email)").eq("org_id", org.orgId),
  ]);

  const [
    { data: loginEvents }, { data: domainRow }, { data: prefsRow },
    { data: localeRow }, { data: signatureRow }, { data: securityRow },
    { data: platformRow }, { data: testimonialRows },
  ] = await Promise.all([
    supabase.from("login_events").select("email, created_at")
      .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(20)
      .then((r) => r, () => ({ data: null })),
    supabase.from("organizations").select("custom_domain")
      .eq("id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("user_prefs").select("prefs")
      .eq("profile_id", org.userId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("profiles").select("locale")
      .eq("id", org.userId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("profiles").select("signature")
      .eq("id", org.userId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("organizations").select("session_timeout_hours, ip_allowlist")
      .eq("id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("organizations").select("support_hours, retention_months, feature_flags")
      .eq("id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("testimonials").select("id, customer_name, quote, approved, created_at")
      .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(20)
      .then((r) => r, () => ({ data: null })),
  ]);
  // API-key scopes (separate query so a pre-scope-column database
  // still lists keys; missing scope reads as read + write).
  const { data: apiKeyScopes } = await supabase.from("api_keys")
    .select("id, scope").eq("org_id", org.orgId)
    .then((r) => r, () => ({ data: null }));
  const scopeByKeyId = new Map(
    ((apiKeyScopes ?? []) as { id: string; scope?: string }[])
      .map((k) => [k.id, k.scope ?? "write"]));
  const prefs = (prefsRow?.prefs ?? {}) as {
    hidePulse?: boolean; hideChecklist?: boolean; compactLists?: boolean;
  };
  const savedLocale = (localeRow as { locale?: string } | null)?.locale ?? "en";
  const savedSignature = (signatureRow as { signature?: string | null } | null)?.signature ?? "";
  // CRM depth: assignment criteria, field permissions, scoring.
  const { data: assignmentCriteria } = await supabase.from("assignment_rules")
    .select("id, territory, min_score").eq("org_id", org.orgId)
    .then((r) => r, () => ({ data: null }));
  const criteriaByRule = new Map(
    ((assignmentCriteria ?? []) as { id: string; territory?: string | null; min_score?: number | null }[])
      .map((r) => [r.id, r]));
  const { data: fieldPermRows } = await supabase.from("crm_field_permissions")
    .select("entity, field, role, access").eq("org_id", org.orgId)
    .then((r) => r, () => ({ data: null }));
  const scoringWeights = await loadScoringWeights(supabase, org.orgId);
  const featureFlagsText = platformRow?.feature_flags &&
    Object.keys(platformRow.feature_flags as object).length > 0
    ? JSON.stringify(platformRow.feature_flags) : "";

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Settings" sub="Workspace, profile, pipeline and audit trail." />
      {params.done && (
        <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>
      )}
      {params.error && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>
      )}
      {params.portal_token && (
        <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <b>Customer portal link for {params.portal_email} — shown only once, valid 30 days:</b>
          <code className="mt-1 block break-all rounded-lg bg-white px-3 py-2 font-mono text-xs">
            {(process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "")}/portal/{params.portal_token}
          </code>
        </div>
      )}
      {newApiKey && <ApiKeyFlash apiKey={newApiKey} />}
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
        <p className="mt-1 text-xs text-slate-500">
          Multiple pipelines, required-field rules, forecast categories and playbooks live in{" "}
          <a href="/dashboard/deals/pipelines" className="font-semibold text-indigo-600 hover:underline">
            Deals → Pipelines &amp; rules
          </a>. Custom record types:{" "}
          <a href="/dashboard/modules" className="font-semibold text-indigo-600 hover:underline">
            Custom modules
          </a>.
        </p>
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
          <Field label="Validation pattern (regex, optional)">
            <input name="validation_regex" placeholder="^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]  (GSTIN)" className={inputCls} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Min (numbers)">
              <input name="validation_min" type="number" className={inputCls} />
            </Field>
            <Field label="Max (numbers)">
              <input name="validation_max" type="number" className={inputCls} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" name="is_required" className="h-4 w-4 rounded" />
            Required on every record
          </label>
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
        {((audit ?? []).filter((a) => !params.audit_q || `${a.action} ${a.target_type}`.toLowerCase().includes(params.audit_q.toLowerCase()))).length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No audit entries yet.</p>
        ) : (
          <ul className="mt-4 space-y-2">
            {(audit ?? []).filter((a) => !params.audit_q || `${a.action} ${a.target_type}`.toLowerCase().includes(params.audit_q.toLowerCase())).slice(0, 50).map((a) => (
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
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">API access</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Connect other tools: <code className="rounded bg-slate-100 px-1">GET /api/v1/leads</code> and{" "}
            <code className="rounded bg-slate-100 px-1">POST /api/v1/leads</code> with header{" "}
            <code className="rounded bg-slate-100 px-1">Authorization: Bearer YOUR_KEY</code>.
            Keys are stored hashed and only ever touch this workspace.
          </p>
          {(apiKeys ?? []).length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {(apiKeys ?? []).map((k) => (
                <li key={k.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
                  <span>
                    <b>{k.name}</b>{" "}
                    <span className="font-mono text-xs text-slate-400">{k.prefix}…</span>
                    <Badge tone={scopeByKeyId.get(k.id) === "read" ? "slate" : "indigo"}>
                      {scopeByKeyId.get(k.id) === "read" ? "read-only" : "read + write"}
                    </Badge>
                    {k.revoked_at && <Badge tone="red">revoked</Badge>}
                  </span>
                  {!k.revoked_at && (
                    <form action={revokeApiKey.bind(null, k.id)}>
                      <button className="text-xs font-semibold text-red-600">Revoke</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
          <form action={createApiKey} className="mt-4 flex flex-wrap gap-2">
            <input name="name" placeholder="Key name (e.g. Website)" className={`${inputCls} min-w-48 flex-1`} />
            <select name="scope" defaultValue="write" aria-label="API key scope" className={inputCls}>
              <option value="write">Read + write</option>
              <option value="read">Read-only</option>
            </select>
            <SubmitButton pendingText="Creating…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Create API key
            </SubmitButton>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Outbound webhooks</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Signed POSTs (HMAC-SHA256 in <code className="rounded bg-slate-100 px-1">X-YourBizz-Signature</code>)
            to Zapier, Make or your own server when events happen.
          </p>
          {(webhooks ?? []).length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {(webhooks ?? []).map((w) => (
                <li key={w.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
                  <span className="min-w-0 truncate">
                    <Badge tone="indigo">{w.event}</Badge>{" "}
                    <span className="text-xs text-slate-500">{w.url}</span>
                  </span>
                  <form action={deleteOutboundWebhook.bind(null, w.id)}>
                    <button className="shrink-0 text-xs font-semibold text-red-600">Delete</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <form action={createOutboundWebhook} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Event">
              <select name="event" className={inputCls} defaultValue="lead.created">
                <option value="lead.created">Lead created</option>
                <option value="form.submitted">Form submitted</option>
                <option value="deal.won">Deal won</option>
                <option value="invoice.paid">Invoice paid</option>
                <option value="custom_record.created">Custom app record created</option>
                <option value="custom_record.updated">Custom app record updated</option>
                <option value="custom_record.deleted">Custom app record deleted</option>
              </select>
            </Field>
            <Field label="HTTPS URL">
              <input name="url" type="url" required placeholder="https://hooks.zapier.com/…" className={inputCls} />
            </Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Adding…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
                Add webhook
              </SubmitButton>
            </div>
          </form>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <MfaCard />
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Language & data</h2>
          <form action={setLocale} className="mt-4 flex flex-wrap items-end gap-3">
            <Field label="Interface language">
              <select name="locale" className={inputCls} defaultValue={savedLocale}>
                <option value="en">English</option>
                <option value="hi">हिन्दी (Hindi navigation)</option>
                <option value="ta">தமிழ் (Tamil navigation)</option>
                <option value="te">తెలుగు (Telugu navigation)</option>
                <option value="mr">मराठी (Marathi navigation)</option>
              </select>
            </Field>
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save language
            </SubmitButton>
          </form>
          <div className="mt-5 flex flex-wrap gap-2">
            <a href="/api/export?entity=audit" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              ↓ Export audit trail (CSV)
            </a>
            <a href="/help" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Help centre
            </a>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-slate-500">
            Your data is yours: export leads, contacts, accounts, products and invoices
            any time from Import / Export — including after cancelling.
          </p>
        </Card>
      </div>


      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Branding & currency</h2>
          <p className="mt-1 text-xs text-slate-500">Brand colour, logo and white-label name show on the customer portal and quote pages. Currency formats amounts on those customer-facing pages; dashboard and GST invoice amounts stay in ₹ (INR).</p>
          <form action={updateBranding} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Brand colour">
              <input name="brand_color" type="color" defaultValue={orgRow?.brand_color ?? "#176b3a"} className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2" />
            </Field>
            <Field label="Currency">
              <select name="currency" className={inputCls} defaultValue={orgRow?.currency ?? "INR"}>
                {["INR", "USD", "AED", "SGD", "GBP", "EUR"].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Logo URL (https)"><input name="logo_url" type="url" defaultValue={orgRow?.logo_url ?? ""} placeholder="https://…" className={inputCls} /></Field>
            <Field label="White-label name"><input name="custom_brand_name" defaultValue={orgRow?.custom_brand_name ?? ""} placeholder="Your brand" className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Save branding
              </SubmitButton>
            </div>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Customer portal link</h2>
          <p className="mt-1 text-xs text-slate-500">
            Send a customer a magic link to see their invoices and tickets and
            pay online — no password needed. Link is shown once, valid 30 days.
          </p>
          <form action={createPortalLink} className="mt-4 flex flex-wrap gap-2">
            <input name="email" type="email" required placeholder="customer@company.com" className={`${inputCls} min-w-52 flex-1`} />
            <SubmitButton pendingText="Creating…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
              Create portal link
            </SubmitButton>
          </form>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Lead assignment rules</h2>
        <p className="mt-1 text-xs text-slate-500">
          New leads (website, API and manual) are assigned by the most
          specific matching rule; ties go round-robin to whoever was
          assigned least recently. Source “any” catches everything;
          territory and minimum score narrow a rule further.
        </p>
        {(assignmentRules ?? []).length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {(assignmentRules ?? []).map((r) => {
              const member = (members ?? []).find((mem) => mem.profile_id === r.assignee_id);
              const prof = member?.profiles as unknown as { full_name: string | null; email: string } | null;
              return (
                <li key={r.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
                  <span><Badge tone="indigo">{r.source}</Badge> → {prof?.full_name ?? prof?.email ?? "teammate"}</span>
                  <form action={deleteAssignmentRule.bind(null, r.id)}>
                    <button className="text-xs font-semibold text-red-600">Remove</button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
        <form action={createAssignmentRule} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Lead source">
            <select name="source" className={inputCls} defaultValue="any">
              <option value="any">Any source</option>
              <option value="website">Website form</option>
              <option value="api">API</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="referral">Referral</option>
            </select>
          </Field>
          <Field label="Assign to">
            <select name="assignee_id" className={inputCls}>
              {(members ?? []).map((mem) => {
                const prof = mem.profiles as unknown as { full_name: string | null; email: string } | null;
                return <option key={mem.profile_id} value={mem.profile_id}>{prof?.full_name ?? prof?.email}</option>;
              })}
            </select>
          </Field>
          <Field label="Territory (optional)">
            <input name="territory" placeholder="e.g. Chennai" className={inputCls} />
          </Field>
          <Field label="Minimum score (optional)">
            <input name="min_score" type="number" min={0} max={100} placeholder="0–100" className={inputCls} />
          </Field>
          <div className="flex items-end">
            <SubmitButton pendingText="Adding…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Add rule
            </SubmitButton>
          </div>
        </form>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Field permissions (CRM)</h2>
        <p className="mt-1 text-xs text-slate-500">
          Hide or lock core CRM fields per role. Hidden fields are removed
          from that role&apos;s list queries and stripped on record pages;
          locked fields cannot be changed in edits or bulk actions.
          Owners and admins always see everything. Only the owner or an
          admin can save these rules.
        </p>
        <form action={saveFieldPermissions} className="mt-4 space-y-5">
          {(Object.keys(CRM_FIELD_CATALOG) as CrmEntity[]).map((entity) => (
            <div key={entity}>
              <h3 className="text-sm font-bold capitalize text-slate-800">{entity}</h3>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-sm">
                  <thead>
                    <tr className="text-xs uppercase tracking-wide text-slate-500">
                      <th className="py-1.5 pr-3">Field</th>
                      {FIELD_RULE_ROLES.map((role) => (
                        <th key={role} className="py-1.5 pr-3 capitalize">{role}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {CRM_FIELD_CATALOG[entity].map((def) => (
                      <tr key={def.key} className="border-t border-slate-100">
                        <td className="py-1.5 pr-3 text-slate-700">{def.label}</td>
                        {FIELD_RULE_ROLES.map((role) => (
                          <td key={role} className="py-1.5 pr-3">
                            <select
                              name={`fp_${entity}_${role}_${def.key}`}
                              aria-label={`${entity} ${def.label} for ${role}`}
                              defaultValue={resolveFieldAccess(fieldPermRows ?? [], entity, role).get(def.key)}
                              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-medium"
                            >
                              <option value="edit">Can edit</option>
                              <option value="readonly">Read only</option>
                              <option value="hidden">Hidden</option>
                            </select>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
            Save field permissions
          </SubmitButton>
        </form>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Lead scoring</h2>
        <p className="mt-1 text-xs text-slate-500">
          Points per lead source and status, plus hot/warm thresholds.
          Engagement (recent activity, notes) and staleness still adjust
          the score automatically. After saving, use “Recalculate lead
          scores” on the Leads page to apply to existing leads.
        </p>
        <form action={saveScoringSettings} className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {([
            ["score_referral", "Referral points", scoringWeights.sourcePoints.referral],
            ["score_event", "Event points", scoringWeights.sourcePoints.event],
            ["score_website", "Website points", scoringWeights.sourcePoints.website],
            ["score_social", "Social points", scoringWeights.sourcePoints.social],
            ["score_advertisement", "Advertisement points", scoringWeights.sourcePoints.advertisement],
            ["score_cold_call", "Cold call points", scoringWeights.sourcePoints.cold_call],
            ["score_other", "Other source points", scoringWeights.sourcePoints.other],
            ["score_qualified", "Qualified points", scoringWeights.qualifiedPoints],
            ["score_contacted", "Contacted points", scoringWeights.contactedPoints],
            ["score_hot", "Hot at score ≥", scoringWeights.hotThreshold],
            ["score_warm", "Warm at score ≥", scoringWeights.warmThreshold],
          ] as [string, string, number][]).map(([name, label, value]) => (
            <Field key={name} label={label}>
              <input name={name} type="number" min={0} max={100} defaultValue={value} className={inputCls} />
            </Field>
          ))}
          <div className="flex items-end">
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save scoring
            </SubmitButton>
          </div>
        </form>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">My preferences</h2>
          <form action={saveUserPrefs} className="mt-4 space-y-3 text-sm">
            <label className="flex items-center gap-2.5"><input type="checkbox" name="hide_pulse" defaultChecked={prefs.hidePulse === true} className="h-4 w-4 rounded" /> Hide cross-app pulse on dashboard</label>
            <label className="flex items-center gap-2.5"><input type="checkbox" name="hide_checklist" defaultChecked={prefs.hideChecklist === true} className="h-4 w-4 rounded" /> Hide setup checklist</label>
            <label className="flex items-center gap-2.5"><input type="checkbox" name="compact_lists" defaultChecked={prefs.compactLists === true} className="h-4 w-4 rounded" /> Compact lists</label>
            <p className="text-xs text-slate-400">Saved per user in your preferences (user_prefs) for the dashboard overview.</p>
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save preferences
            </SubmitButton>
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Data retention</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Archive stale unqualified leads and closed tickets. Archiving hides
            them from daily work without deleting — export first if you need a copy.
          </p>
          <form action={archiveOldRecords} className="mt-4 flex flex-wrap items-end gap-3">
            <Field label="Older than (days)">
              <input name="days" type="number" min={30} max={3650} defaultValue={365} className={inputCls} />
            </Field>
            <SubmitButton pendingText="Archiving…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
              Archive old records
            </SubmitButton>
          </form>
          <form className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4" action="/dashboard/settings" method="get">
            <input name="audit_q" defaultValue={params.audit_q ?? ""} placeholder="Filter audit trail (e.g. invoice, lead, delete)…" className={`${inputCls} min-w-52 flex-1`} />
            <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Filter audit
            </button>
          </form>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Login history</h2>
          <p className="mt-1 text-xs text-slate-500">Recent sign-ins to this workspace.</p>
          {(loginEvents ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No logins recorded yet — they appear here as your team signs in.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {(loginEvents ?? []).map((e, i) => (
                <li key={i} className="flex items-center justify-between py-2">
                  <span className="truncate text-slate-700">{e.email ?? "Team member"}</span>
                  <span className="shrink-0 text-xs text-slate-400">{fmtDateTime(e.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Custom domain</h2>
          <p className="mt-1 text-xs text-slate-500">
            Use your own domain (e.g. app.yourcompany.com). After saving, add a CNAME
            pointing to cname.vercel-dns.com and add the domain in Vercel project settings.
          </p>
          <form action={updateCustomDomain} className="mt-4 flex gap-2">
            <input name="custom_domain" defaultValue={domainRow?.custom_domain ?? ""}
              placeholder="app.yourcompany.com" aria-label="Custom domain" className={inputCls} />
            <SubmitButton pendingText="Saving…" className="shrink-0 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save
            </SubmitButton>
          </form>
          <h3 className="mt-6 font-semibold text-slate-900">API usage</h3>
          <p className="mt-1 text-xs text-slate-500">
            {(apiKeys ?? []).filter((k) => !k.revoked_at).length} active key(s) ·
            limit 120 requests/minute per key (X-RateLimit headers on every 429).
          </p>
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {(apiKeys ?? []).map((k) => (
              <li key={k.id} className="flex items-center justify-between py-2">
                <span className="truncate text-slate-700">{k.name} <code className="text-xs text-slate-400">{k.prefix}…</code></span>
                <span className="shrink-0 text-xs text-slate-400">
                  {k.revoked_at ? "revoked" : k.last_used_at ? `last used ${fmtDateTime(k.last_used_at)}` : "never used"}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Export everything</h2>
          <p className="mt-1 text-sm text-slate-500">
            One file with leads, contacts, deals, invoices, expenses, products,
            tickets, projects and more. Your data is never locked in.
          </p>
          <a href="/api/export-all"
            className="mt-4 inline-block rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
            Download workspace export (JSON)
          </a>
          <p className="mt-3 text-xs text-slate-400">
            Owners also receive a weekly backup summary email every Monday.
          </p>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Session &amp; IP security</h2>
          <p className="mt-1 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800">
            Recorded only — <b>not enforced yet</b>. Saving these does not sign anyone
            out or block any IP today; they are kept for owner review until enforcement ships.
          </p>
          <form action={updateSecuritySettings} className="mt-4 grid gap-3">
            <Field label="Session timeout (hours, 0 = clear)">
              <input name="session_timeout_hours" type="number" min={0} max={720} placeholder="24"
                defaultValue={securityRow?.session_timeout_hours ?? ""} className={inputCls} />
            </Field>
            <Field label="IP allowlist for admins (comma-separated; type none to clear)">
              <input name="ip_allowlist" placeholder="103.21.44.10, 49.37.12.8"
                defaultValue={securityRow?.ip_allowlist ?? ""} className={inputCls} />
            </Field>
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save security settings
            </SubmitButton>
          </form>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Platform controls</h2>
          <p className="mt-1 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800">
            Recorded only — <b>not applied automatically yet</b>. Support hours are not
            shown to customers, retention does not delete or archive anything on its
            own (use Data retention archiving above), and feature flags do not switch
            features on or off today.
          </p>
          <form action={updatePlatformSettings} className="mt-4 grid gap-3">
            <Field label="Support hours (type none to clear)">
              <input name="support_hours" placeholder="Mon–Sat, 9 AM – 7 PM IST"
                defaultValue={platformRow?.support_hours ?? ""} className={inputCls} />
            </Field>
            <Field label="Data retention (months, 0 = keep all)">
              <input name="retention_months" type="number" min={0} max={120}
                defaultValue={platformRow?.retention_months ?? ""} className={inputCls} />
            </Field>
            <Field label="Feature flags (JSON object)">
              <input name="feature_flags" placeholder='{"new_dashboard": true}'
                defaultValue={featureFlagsText} className={inputCls} />
            </Field>
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save platform settings
            </SubmitButton>
          </form>
          <p className="mt-3 text-xs text-slate-400">
            Read-only API keys can fetch records but every create/write
            call is refused, on leads, contacts, deals and invoices alike.
            Webhook deliveries are logged with status. Bulk exports/deletes appear
            in the audit trail above.
          </p>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Customer testimonials</h2>
          <p className="mt-1 text-xs text-slate-500">
            Approved testimonials appear on your public pages (and the
            YourBizz landing page). Unapproved ones stay private to this
            workspace. Approved customer reviews from the Reviews module
            show on pages too.
          </p>
          {(testimonialRows ?? []).length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {(testimonialRows ?? []).map((t) => (
                <li key={t.id} className="rounded-xl bg-slate-50 px-4 py-2.5">
                  <span className="text-slate-700">“{t.quote}”</span>{" "}
                  <span className="text-xs text-slate-400">— {t.customer_name}</span>{" "}
                  {t.approved
                    ? <Badge tone="green">live on landing</Badge>
                    : <Badge tone="slate">not approved</Badge>}
                </li>
              ))}
            </ul>
          )}
          <form action={addTestimonial} className="mt-4 grid gap-3">
            <Field label="Customer name"><input name="customer_name" required placeholder="Priya — Acme Traders" className={inputCls} /></Field>
            <Field label="Quote"><input name="quote" required placeholder="Invoices and WhatsApp in one place. Brilliant." className={inputCls} /></Field>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" name="approved" className="h-4 w-4 rounded" />
              Approved to publish (customer consented)
            </label>
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
              Save testimonial
            </SubmitButton>
          </form>
          <div className="mt-4">
            <EmbeddedOnPages supabase={supabase} orgId={org.orgId} orgSlug={org.orgSlug}
              blockTypes={EMBED_SOURCES.reviews.blockTypes}
              note="Review/testimonial sections on these pages show approved testimonials and approved customer reviews live — approve here or in Reviews and the page updates. Quotes typed into a page section override them." />
          </div>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Email signature</h2>
          <p className="mt-1 text-xs text-slate-500">
            Appended automatically to emails you send from lead and contact records.
          </p>
          <form action={saveSignature} className="mt-4 grid gap-3">
            <Field label="Your signature">
              <textarea name="signature" rows={3} defaultValue={savedSignature} placeholder={"Best regards,\nYour name\nYour company · +91 …"} className={inputCls} />
            </Field>
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save signature
            </SubmitButton>
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Post status incident</h2>
          <form action={addIncident} className="mt-4 grid gap-3">
            <Field label="Title"><input name="title" placeholder="Email delays" className={inputCls} /></Field>
            <Field label="Detail"><input name="detail" placeholder="Resend queue delayed; monitoring." className={inputCls} /></Field>
            <SubmitButton pendingText="Posting…" className="rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700">
              Post to /status
            </SubmitButton>
          </form>
        </Card>
      </div>
    </div>
  );
}