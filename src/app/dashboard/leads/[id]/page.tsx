import Link from "next/link";
import { CustomFieldsCard } from "@/components/custom-fields-card";
import { RecordFiles } from "@/components/record-files";
import { RecordTimeline } from "@/components/record-timeline";
import { JourneyCard } from "@/components/journey-card";
import { Customer360Card } from "@/components/customer-360";
import { LifecycleTraceCard } from "@/components/lifecycle-trace";
import { CadenceCard } from "@/components/cadence-card";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { Card, Badge, Btn, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDateTime, daysAgo } from "@/lib/utils";
import { scoreLead } from "@/lib/ai-engine";
import { updateLead, deleteLead, convertLead, addNote, sendWhatsAppMessage, sendRecordEmail } from "../../actions";
import { logCallOutcome, saveMeetingNotes } from "../../batch3-actions";
import { completeness, emailTypoSuggestion, isIndianMobile, looksJunkLead } from "@/lib/quality";
import { toggleLeadVip, toggleDoNotContact } from "../../batch4-actions";
import { hiddenFields, stripHiddenFields } from "@/lib/crm-depth";
import { loadFieldAccess, loadScoringWeights } from "@/lib/crm-permissions";

export default async function LeadDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createClient();

  const { data: leadRow } = await supabase
    .from("leads")
    .select("*")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single();
  if (!leadRow) notFound();
  // Field-level permissions: hidden values are stripped server-side
  // before anything renders.
  const hidden = hiddenFields(await loadFieldAccess(supabase, org.orgId, "leads", org.role));
  const lead = stripHiddenFields(
    leadRow as unknown as Record<string, unknown>, hidden
  ) as typeof leadRow;

  const [{ data: notes }, { data: activities }] = await Promise.all([
    supabase.from("notes").select("*").eq("org_id", org.orgId).eq("related_type", "lead").eq("related_id", id).order("created_at", { ascending: false }).limit(20),
    supabase.from("activities").select("*").eq("org_id", org.orgId).eq("related_type", "lead").eq("related_id", id).order("created_at", { ascending: false }).limit(20),
  ]);

  const engagement = [...(activities ?? []), ...(notes ?? [])]
    .map((r) => r.created_at as string).sort().reverse();
  const lastAct = engagement[0];
  const weights = await loadScoringWeights(supabase, org.orgId);
  const breakdown = scoreLead({
    source: leadRow.source,
    status: leadRow.status,
    hasEmail: !!leadRow.email,
    hasPhone: !!leadRow.phone,
    hasCompany: !!leadRow.company,
    daysSinceCreated: daysAgo(leadRow.created_at) ?? 0,
    activityCount: Math.min(50, engagement.length),
    lastActivityDaysAgo: lastAct ? daysAgo(lastAct) : null,
  }, weights);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/dashboard/leads" className="text-sm font-medium text-indigo-600 hover:text-indigo-800">← All leads</Link>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            {lead.first_name} {lead.last_name}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {hidden.has("company") ? "Company hidden" : (lead.company ?? "No company")} · {hidden.has("email") ? "Email hidden" : (lead.email ?? "No email")} · {hidden.has("phone") ? "Phone hidden" : (lead.phone ?? "No phone")}
          </p>
        </div>
        <div className="flex gap-2">
          <Badge tone={lead.status === "converted" ? "green" : lead.status === "qualified" ? "indigo" : "amber"}>{lead.status}</Badge>
          {hidden.has("score") ? (
            <Badge tone="slate">Score hidden for your role</Badge>
          ) : (
            <Badge tone={breakdown.band === "hot" ? "red" : breakdown.band === "warm" ? "amber" : "slate"}>
              Score {breakdown.score} · {breakdown.band}
            </Badge>
          )}
        </div>
      </div>

      <DoneErrorBanner done={query.done} error={query.error} />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* AI score breakdown */}
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">✦ YourBizz Intelligence — why this score</h2>
            <p className="mt-1 text-xs text-slate-500">Computed in your backend from this record only. No external AI calls.</p>
            {breakdown.reasons.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No strong signals yet — add contact details and log activity.</p>
            ) : (
              <ul className="mt-3 space-y-1.5">
                {breakdown.reasons.map((r) => (
                  <li key={r} className="text-sm text-slate-700">• {r}</li>
                ))}
              </ul>
            )}
            <div className="mt-4 h-3 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400" style={{ width: `${breakdown.score}%` }} />
            </div>
          </Card>

          {/* Edit */}
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Edit lead</h2>
            <form action={updateLead.bind(null, lead.id)} className="mt-4 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First name"><input name="first_name" required defaultValue={lead.first_name} className={inputCls} /></Field>
                <Field label="Last name"><input name="last_name" required defaultValue={lead.last_name} className={inputCls} /></Field>
                <Field label="Email"><input name="email" type="email" defaultValue={lead.email ?? ""} className={inputCls} /></Field>
                <Field label="Phone"><input name="phone" defaultValue={lead.phone ?? ""} className={inputCls} /></Field>
                <Field label="Company"><input name="company" defaultValue={lead.company ?? ""} className={inputCls} /></Field>
                <Field label="Source">
                  <select name="source" defaultValue={lead.source} className={inputCls}>
                    {["website", "referral", "social", "advertisement", "event", "cold_call", "other"].map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Status">
                  <select name="status" defaultValue={lead.status} className={inputCls}>
                    {["new", "contacted", "qualified", "unqualified", "converted"].map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save changes</button>
            </form>
          </Card>

          {/* Timeline */}
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Timeline</h2>
            {(activities ?? []).length === 0 && (notes ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No activity yet. Log a call, send a WhatsApp, or add a note.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {(notes ?? []).map((n) => (
                  <li key={n.id} className="rounded-xl bg-amber-50 px-4 py-3 text-sm">
                    <span className="font-medium text-amber-800">📝 Note</span>
                    <p className="mt-1 text-slate-700">{n.body}</p>
                    <p className="mt-1 text-xs text-slate-400">{fmtDateTime(n.created_at)}</p>
                  </li>
                ))}
                {(activities ?? []).map((a) => (
                  <li key={a.id} className="rounded-xl bg-slate-50 px-4 py-3 text-sm">
                    <Badge tone="slate">{a.kind}</Badge>
                    <span className="ml-2 font-medium text-slate-900">{a.subject}</span>
                    {a.body && <p className="mt-1 text-slate-600">{a.body}</p>}
                    <p className="mt-1 text-xs text-slate-400">{fmtDateTime(a.created_at)}</p>
                  </li>
                ))}
              </ul>
            )}
            <form action={addNote} className="mt-4 flex gap-2">
              <input type="hidden" name="related_type" value="lead" />
              <input type="hidden" name="related_id" value={lead.id} />
              <input name="body" required placeholder="Add a private note…" className={`${inputCls} flex-1`} />
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Add</button>
            </form>
          </Card>
        </div>

        <div className="space-y-6">
          {/* Convert */}
          {lead.status !== "converted" && (
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">Convert lead</h2>
              <p className="mt-1 text-xs text-slate-500">Creates a contact, an account (from company) and optionally a deal.</p>
              <form action={convertLead.bind(null, lead.id)} className="mt-4 space-y-3">
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" name="make_deal" defaultChecked className="h-4 w-4 accent-indigo-600" />
                  Also create a deal
                </label>
                <Field label="Deal value (₹, optional)">
                  <input name="amount_rupees" type="number" min={0} placeholder="50000" className={inputCls} />
                </Field>
                <button className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                  Convert to customer →
                </button>
              </form>
            </Card>
          )}

          {/* Reach out */}
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Reach out</h2>
            <form action={sendWhatsAppMessage} className="mt-4 space-y-3">
              <input type="hidden" name="related_type" value="lead" />
              <input type="hidden" name="related_id" value={lead.id} />
              <input type="hidden" name="to" value={lead.phone ?? ""} />
              <Field label="WhatsApp message">
                <textarea name="body" required rows={3} placeholder="Hi! Thanks for your interest…" className={inputCls} />
              </Field>
              <button className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                Send WhatsApp
              </button>
              {!lead.phone && <p className="text-xs text-amber-600">Add a phone number to enable WhatsApp.</p>}
            </form>
            <form action={sendRecordEmail} className="mt-5 space-y-3 border-t border-slate-100 pt-4">
              <input type="hidden" name="related_type" value="lead" />
              <input type="hidden" name="related_id" value={lead.id} />
              <input type="hidden" name="to" value={lead.email ?? ""} />
              <Field label="Email subject">
                <input name="subject" required placeholder="Quick question" className={inputCls} />
              </Field>
              <Field label="Email body">
                <textarea name="body" required rows={3} placeholder="Hi…" className={inputCls} />
              </Field>
              <button className="w-full rounded-xl border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                Send email
              </button>
              {!lead.email && <p className="text-xs text-amber-600">Add an email address to enable email.</p>}
            </form>
          </Card>

          <CustomFieldsCard orgId={org.orgId} entity="lead" recordId={lead.id} values={lead.custom_values as Record<string, unknown> | null} />
          {/* Danger */}
          <Card className="p-5">
            <h2 className="font-semibold text-red-700">Danger zone</h2>
            <form action={deleteLead.bind(null, lead.id)} className="mt-3">
              <button className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">
                Delete lead
              </button>
            </form>
          </Card>
        </div>
      </div>
      {(() => {
        const acts = activities ?? [];
        const hours = acts.map((a) => new Date(a.created_at as string).getHours());
        const bestHour = hours.length
          ? hours.sort((a, b) =>
              hours.filter((h) => h === b).length - hours.filter((h) => h === a).length)[0]
          : null;
        const engagement = Math.min(100, acts.length * 12 + (notes ?? []).length * 6);
        return (
          <div className="flex flex-wrap gap-3 text-sm">
            <span className="rounded-full bg-indigo-50 px-3.5 py-1.5 font-medium text-indigo-800">
              Engagement score: <b>{engagement}/100</b>
            </span>
            {bestHour !== null && (
              <span className="rounded-full bg-cyan-50 px-3.5 py-1.5 font-medium text-cyan-800">
                Best time to contact: around <b>{bestHour}:00</b> (from activity pattern)
              </span>
            )}
          </div>
        );
      })()}
      {(() => {
        const last = lastAct ? new Date(lastAct).getTime() : new Date(lead.created_at).getTime();
        const days = Math.floor((Date.now() - last) / 86400000);
        if (days < 3 || ["converted", "unqualified"].includes(lead.status)) return null;
        return (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            <b>Smart follow-up:</b> no activity for {days} days.
            {lead.phone ? " A short WhatsApp check-in usually works best — use the WhatsApp box on this page." : lead.email ? " Send a short email check-in from this page." : " Add a phone or email to follow up."}
          </div>
        );
      })()}
      {(() => {
        const pct = completeness([lead.first_name, lead.last_name, lead.email,
          lead.phone, lead.company, (lead as { city?: string }).city]);
        const typo = lead.email ? emailTypoSuggestion(lead.email) : null;
        const junk = looksJunkLead(lead.first_name, lead.email);
        const badPhone = lead.phone && !isIndianMobile(lead.phone);
        return (
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold text-slate-900">
                Record quality: {pct}% complete
                {(lead as { is_vip?: boolean }).is_vip ? " · ⭐ VIP" : ""}
                {(lead as { do_not_contact?: boolean }).do_not_contact ? " · 🚫 Do not contact" : ""}
              </h2>
              <div className="flex gap-2">
                <form action={toggleLeadVip.bind(null, lead.id, !(lead as { is_vip?: boolean }).is_vip)}>
                  <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-amber-50">
                    {(lead as { is_vip?: boolean }).is_vip ? "Remove VIP" : "Mark VIP ⭐"}
                  </button>
                </form>
                <form action={toggleDoNotContact.bind(null, lead.id, !(lead as { do_not_contact?: boolean }).do_not_contact)}>
                  <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-red-50">
                    {(lead as { do_not_contact?: boolean }).do_not_contact ? "Allow contact" : "Do not contact"}
                  </button>
                </form>
              </div>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-2 space-y-1 text-sm">
              {typo && <p className="text-amber-700">Email looks mistyped — did you mean <b>{typo}</b>?</p>}
              {junk && <p className="font-semibold text-red-600">Possible junk lead (test name or disposable email).</p>}
              {badPhone && <p className="text-amber-700">Phone is not a valid Indian mobile format.</p>}
            </div>
          </Card>
        );
      })()}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Call outcome</h2>
          <form action={logCallOutcome} className="mt-3 flex flex-wrap gap-2">
            <input type="hidden" name="lead_id" value={lead.id} />
            {["interested", "callback", "not_interested", "no_answer", "wrong_number"].map((o) => (
              <button key={o} name="outcome" value={o}
                className="rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold capitalize text-slate-700 hover:bg-indigo-50 hover:text-indigo-700">
                {o.replace("_", " ")}
              </button>
            ))}
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Meeting notes</h2>
          <form action={saveMeetingNotes} className="mt-3 space-y-3">
            <input type="hidden" name="lead_id" value={lead.id} />
            <Field label="Notes"><textarea name="notes" rows={2} className={inputCls} placeholder="What was discussed…" /></Field>
            <Field label="Next step (creates a task)"><input name="next_step" className={inputCls} placeholder="Send revised quote" /></Field>
            <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save notes
            </button>
          </form>
        </Card>
      </div>
      <JourneyCard leadId={lead.id} leadName={`${lead.first_name} ${lead.last_name}`.trim()} />
      <LifecycleTraceCard orgId={org.orgId} leadId={lead.id} contactId={lead.converted_contact_id} />
      <CadenceCard orgId={org.orgId} kind="lead" recordId={lead.id} email={lead.email} name={`${lead.first_name} ${lead.last_name}`.trim()} />
      <Customer360Card org={org} kind="lead" id={lead.id} />
      <RecordTimeline orgId={org.orgId} relatedType="lead" relatedId={lead.id} email={lead.email} />
      <RecordFiles orgId={org.orgId} relatedType="lead" relatedId={lead.id} back={`/dashboard/leads/${lead.id}`} />
    </div>
  );
}