import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { CampaignsDepth } from "@/components/depth2/campaigns-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDate, fmtDateTime, inrShort } from "@/lib/utils";
import { createCampaign, deleteCampaign, duplicateCampaign } from "../actions";
import { createEmailTemplate, scheduleMessage, addSegment, addSocialDraft } from "../batch4-actions";
import { subjectScore, spamWordsIn } from "@/lib/quality";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy } from "@/lib/list-enhance";
import { EmbeddedOnPages } from "@/components/embedded-on-pages";
import { EMBED_SOURCES } from "@/lib/cross-app-embeds";

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; highlight?: string; created?: string; q?: string; status?: string; type?: string; sort?: string }> }) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: campaigns } = await supabase
    .from("campaigns")
    .select("*, campaign_members(count)")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false });
  const [{ data: templates }, { data: segments }, { data: socialDrafts }] =
    await Promise.all([
      supabase.from("email_templates").select("id, name, subject, body, created_at")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("audience_segments").select("id, name, filter_json, created_at")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("social_drafts")
        .select("id, platform, body, scheduled_for, status, created_at")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
    ]);

  const allCampaigns = campaigns ?? [];
  const statusCounts = countBy(allCampaigns, (c) => c.status);
  const typeCounts = countBy(allCampaigns, (c) => c.type);
  const filteredCampaigns = sortBy(
    filterByQuery(allCampaigns, params.q ?? "", (c) => [c.name, c.type, c.status])
      .filter((c) => (!params.status || c.status === params.status) && (!params.type || c.type === params.type)),
    (c) => (params.sort === "budget" ? c.budget_paise : params.sort === "name" ? c.name : c.created_at),
    params.sort === "name" ? "asc" : "desc",
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Campaigns" sub="Email, WhatsApp, social and event campaigns." />
      <DoneErrorBanner done={params.done} error={params.error} />
      <EmbeddedOnPages supabase={supabase} orgId={org.orgId} orgSlug={org.orgSlug}
        blockTypes={EMBED_SOURCES.campaigns.blockTypes}
        note="Newsletter sections on these pages add subscribers to the same audience Campaigns sends to — one list, edited here." />
      <CampaignsDepth orgId={org.orgId} />
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New campaign</h2>
        <form action={createCampaign} className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Name"><input name="name" required placeholder="Diwali Offer 2026" className={inputCls} /></Field>
          <Field label="Type">
            <select name="type" className={inputCls} defaultValue="email">
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="social">Social</option>
              <option value="event">Event</option>
              <option value="ads">Ads</option>
              <option value="other">Other</option>
            </select>
          </Field>
          <Field label="Status">
            <select name="status" className={inputCls} defaultValue="planned">
              <option value="planned">Planned</option>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
            </select>
          </Field>
          <Field label="Budget (₹)"><input name="budget_rupees" type="number" min={0} placeholder="50000" className={inputCls} /></Field>
          <Field label="Start date"><input name="start_date" type="date" className={inputCls} /></Field>
          <Field label="End date"><input name="end_date" type="date" className={inputCls} /></Field>
          <Field label="A/B test subject B (email campaigns)"><input name="subject_b" placeholder="Alternative subject line to test" className={inputCls} /></Field>
          <div className="sm:col-span-2">
            <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Create campaign</button>
          </div>
        </form>
      </Card>
      {allCampaigns.length > 0 && (
        <ListToolbar action="/dashboard/campaigns" q={params.q} placeholder="Search campaigns by name…"
          filters={[
            { name: "status", label: "Status", value: params.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s} (${n})` })) },
            { name: "type", label: "Type", value: params.type, options: [...typeCounts].map(([t, n]) => ({ value: t, label: `${t} (${n})` })) },
          ]}
          sort={{ value: params.sort, options: [{ value: "", label: "newest first" }, { value: "budget", label: "budget, high first" }, { value: "name", label: "name A–Z" }] }}
          resultCount={filteredCampaigns.length} totalCount={allCampaigns.length} noun="campaigns" />
      )}
      {allCampaigns.length === 0 ? (
        <Card><EmptyState icon="campaigns" title="No campaigns yet" sub="Launch your first campaign above." /></Card>
      ) : filteredCampaigns.length === 0 ? (
        <NoResults noun="campaigns" clearHref="/dashboard/campaigns" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {filteredCampaigns.map((c) => (
            <Card key={c.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-bold text-slate-900">{c.name}</h3>
                <Badge tone={c.status === "active" ? "green" : c.status === "completed" ? "indigo" : "slate"}>{c.status}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-500">
                {c.type} · Budget {inrShort(c.budget_paise)} · {c.start_date ? fmtDate(c.start_date) : "—"} → {c.end_date ? fmtDate(c.end_date) : "—"}
              </p>
              <p className="mt-3 text-xs text-slate-400">
                {(c.campaign_members as unknown as { count: number }[] | null)?.[0]?.count ?? 0} members
              </p>
              <div className="mt-3 flex flex-wrap items-start gap-2">
                <form action={duplicateCampaign.bind(null, c.id)}>
                  <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Duplicate</button>
                </form>
                <details>
                  <summary className="cursor-pointer rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100">Delete</summary>
                  <form action={deleteCampaign.bind(null, c.id)} className="mt-2">
                    <p className="text-sm text-slate-600">Are you sure? This permanently deletes “{c.name}” and its member list.</p>
                    <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, delete campaign</button>
                  </form>
                </details>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Festive campaign calendar</h2>
        <ul className="mt-3 grid gap-2 text-sm text-slate-600 sm:grid-cols-2">
          {[
            ["Pongal / Makar Sankranti", "January — harvest offers, new-year pricing"],
            ["Ramadan / Eid", "Gifting bundles, evening WhatsApp broadcasts"],
            ["Akshaya Tritiya", "Gold/jewellery & big-ticket offers"],
            ["Onam", "Kerala-focused festive combos"],
            ["Navratri / Dussehra", "9-day drip sequence"],
            ["Diwali", "Biggest sale — start 3 weeks early, A/B test subjects"],
            ["Christmas / New Year", "Year-end clearance + loyalty rewards"],
            ["Financial year-end", "March — GST-ready invoicing push for B2B"],
          ].map(([name, tip]) => (
            <li key={name} className="rounded-xl bg-slate-50 px-4 py-3">
              <b className="text-slate-800">{name}</b> — {tip}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-slate-400">
          Tip: add UTM tags to form links (e.g. ?utm_source=instagram&amp;utm_campaign=diwali)
          and source ROI on Analytics shows what worked.
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Email templates &amp; subject scorer</h2>
          {(campaigns ?? []).slice(0, 3).map((c) => {
            const scored = subjectScore(c.subject ?? "");
            const spam = spamWordsIn(`${c.subject ?? ""} ${c.body ?? ""}`);
            return (
              <p key={c.id} className="mt-2 text-sm text-slate-600">
                “{c.subject}” — subject score <b>{scored.score}/100</b>
                {scored.tips[0] ? ` · ${scored.tips[0]}` : ""}
                {spam.length > 0 ? <span className="font-semibold text-red-600"> · spam words: {spam.join(", ")}</span> : ""}
              </p>
            );
          })}
          <form action={createEmailTemplate} className="mt-4 grid gap-3">
            <Field label="Template name"><input name="name" required placeholder="Festive offer" className={inputCls} /></Field>
            <Field label="Subject"><input name="subject" placeholder="20% off ends Sunday?" className={inputCls} /></Field>
            <Field label="Body"><textarea name="body" rows={3} className={inputCls} /></Field>
            <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save template</button>
          </form>
          <h3 className="mt-5 font-semibold text-slate-900">Saved templates ({(templates ?? []).length})</h3>
          {(templates ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No templates saved yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {(templates ?? []).map((t) => (
                <li key={t.id} className="py-2.5">
                  <b className="text-slate-800">{t.name}</b>
                  {t.subject ? <span className="text-slate-500"> · “{t.subject}”</span> : null}
                  {t.body ? <span className="block truncate text-xs text-slate-400">{t.body}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Segments, scheduling &amp; social queue</h2>
          <form action={addSegment} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Segment name"><input name="name" required placeholder="Chennai customers" className={inputCls} /></Field>
            <Field label="Lifecycle">
              <select name="lifecycle" className={inputCls} defaultValue="customer">
                {["lead", "mql", "sql", "customer", "churned"].map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </Field>
            <Field label="City"><input name="city" className={inputCls} /></Field>
            <div className="flex items-end">
              <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Save segment</button>
            </div>
          </form>
          <form action={scheduleMessage} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Channel">
              <select name="channel" className={inputCls} defaultValue="email">
                <option value="email">Email</option><option value="whatsapp">WhatsApp</option>
              </select>
            </Field>
            <Field label="Send at"><input name="send_at" type="datetime-local" className={inputCls} /></Field>
            <Field label="Recipient"><input name="recipient" required className={inputCls} /></Field>
            <Field label="Message"><input name="body" required className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Schedule message</button>
            </div>
          </form>
          <form action={addSocialDraft} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Platform">
              <select name="platform" className={inputCls} defaultValue="instagram">
                {["instagram", "facebook", "linkedin", "x", "youtube"].map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </Field>
            <Field label="Schedule for"><input name="scheduled_for" type="datetime-local" className={inputCls} /></Field>
            <Field label="Post"><input name="body" required placeholder="Diwali offer is live…" className={inputCls} /></Field>
            <div className="flex items-end">
              <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Queue post</button>
            </div>
          </form>
          <h3 className="mt-5 font-semibold text-slate-900">Saved segments ({(segments ?? []).length})</h3>
          {(segments ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No segments saved yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {(segments ?? []).map((s) => {
                const f = (s.filter_json ?? {}) as { lifecycle?: string | null; city?: string | null };
                return (
                  <li key={s.id} className="flex flex-wrap justify-between gap-2 py-2.5">
                    <b className="text-slate-800">{s.name}</b>
                    <span className="text-slate-500">
                      {[f.lifecycle, f.city].filter(Boolean).join(" · ") || "all contacts"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <h3 className="mt-5 font-semibold text-slate-900">Social drafts ({(socialDrafts ?? []).length})</h3>
          {(socialDrafts ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No social posts queued yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {(socialDrafts ?? []).map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-2 py-2.5">
                  <span className="min-w-0 flex-1">
                    <b className="capitalize text-slate-800">{d.platform}</b>
                    <span className="text-slate-500">
                      {" "}· {d.body}
                      {d.scheduled_for ? ` · ${fmtDateTime(d.scheduled_for)}` : ""}
                    </span>
                  </span>
                  <Badge tone={d.status === "posted" ? "green" : d.status === "scheduled" ? "amber" : "slate"}>
                    {d.status}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}