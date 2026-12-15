import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { planById } from "@/lib/plans";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { createWebForm, toggleWebForm } from "../suite-actions";

export default async function FormsPage() {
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
  const subs = submissions ?? [];
  const limit = planById(org.effectivePlan).forms;
  const manager = canManage(org.role);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Forms"
        sub="Public web-to-lead forms. Every submission becomes a CRM lead — spam bots are stopped by honeypot, timing and rate-limit checks."
        action={<Badge tone="indigo">{list.length} / {limit} forms</Badge>}
      />

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New form</h2>
        {manager ? (
          <form action={createWebForm} className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Form name"><input name="name" required placeholder="Website enquiry" maxLength={80} className={inputCls} /></Field>
            <Field label="Headline shown to visitors"><input name="headline" placeholder="Get a free quote in 24 hours" maxLength={160} className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto">
                Create form
              </button>
              <p className="mt-2 text-xs text-slate-400">
                Share the public link on your website, Instagram bio or WhatsApp status.
              </p>
            </div>
          </form>
        ) : (
          <p className="mt-3 text-sm text-slate-500">Only owners, admins and managers can create forms.</p>
        )}
      </Card>

      {list.length === 0 ? (
        <Card><EmptyState icon="edit" title="No forms yet" sub="Create a form and share its link — submissions land in Leads automatically, scored and ready to follow up." /></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {list.map((f) => (
            <Card key={f.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate font-bold text-slate-900">{f.name}</h3>
                  {f.headline && <p className="mt-0.5 truncate text-sm text-slate-500">{f.headline}</p>}
                </div>
                <Badge tone={f.is_active ? "green" : "slate"}>{f.is_active ? "live" : "paused"}</Badge>
              </div>
              <p className="mt-3 break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600">
                /f/{f.slug}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link href={`/f/${f.slug}`} target="_blank" className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                  Open public form
                </Link>
                {manager && (
                  <form action={toggleWebForm.bind(null, f.id, !f.is_active)}>
                    <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      {f.is_active ? "Pause" : "Resume"}
                    </button>
                  </form>
                )}
              </div>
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
    </div>
  );
}
