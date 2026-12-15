import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls } from "@/components/ui";
import { fmtDate, inrShort } from "@/lib/utils";
import { createCampaign } from "../actions";

export default async function CampaignsPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: campaigns } = await supabase
    .from("campaigns")
    .select("*, campaign_members(count)")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false });

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Campaigns" sub="Email, WhatsApp, social and event campaigns." />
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
      {(campaigns ?? []).length === 0 ? (
        <Card><EmptyState icon="campaigns" title="No campaigns yet" sub="Launch your first campaign above." /></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {(campaigns ?? []).map((c) => (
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
    </div>
  );
}