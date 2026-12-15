import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { logActivity } from "../actions";
import { Field, inputCls } from "@/components/ui";

export default async function ActivitiesPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: activities } = await supabase
    .from("activities")
    .select("*")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .limit(100);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Activities" sub="Every call, meeting, email, WhatsApp and note — one timeline." />
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Log an activity</h2>
        <form action={logActivity} className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Type">
              <select name="kind" className={inputCls} defaultValue="call">
                <option value="call">Call</option>
                <option value="meeting">Meeting</option>
                <option value="email">Email</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="note">Note</option>
              </select>
            </Field>
            <Field label="Subject"><input name="subject" required placeholder="Discovery call with Acme" className={inputCls} /></Field>
          </div>
          <Field label="Notes"><textarea name="body" rows={2} placeholder="What happened?" className={inputCls} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="YourBizzd to">
              <select name="related_type" className={inputCls} defaultValue="">
                <option value="">None</option>
                <option value="lead">Lead</option>
                <option value="contact">Contact</option>
                <option value="account">Account</option>
                <option value="deal">Deal</option>
                <option value="case">Case</option>
              </select>
            </Field>
            <Field label="Record ID (from the record page URL)">
              <input name="related_id" placeholder="Paste the UUID" className={inputCls} />
            </Field>
          </div>
          <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Log activity</button>
        </form>
      </Card>
      {(activities ?? []).length === 0 ? (
        <Card><EmptyState icon="activities" title="No activities yet" sub="Log your first call or meeting above." /></Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {(activities ?? []).map((a) => (
            <div key={a.id} className="flex items-start justify-between gap-4 px-5 py-4">
              <div className="min-w-0">
                <Badge tone={a.kind === "whatsapp" ? "green" : a.kind === "email" ? "blue" : "slate"}>{a.kind}</Badge>
                <span className="ml-2 text-sm font-medium text-slate-900">{a.subject}</span>
                {a.body && <p className="mt-1 truncate text-sm text-slate-500">{a.body}</p>}
              </div>
              <span className="shrink-0 text-xs text-slate-400">{fmtDateTime(a.created_at)}</span>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
