import Link from "next/link";
import { redirect } from "next/navigation";
import { getOrgContext } from "@/lib/org";
import { SUITE_APPS, APP_GROUPS } from "@/lib/apps";
import {
  planAllowsApp, planById, trialDaysLeft, PLAN_APP_MIN_PLAN,
} from "@/lib/plans";
import { PageHeader, Card, Badge } from "@/components/ui";
import { Icon } from "@/components/icons";

export default async function AppsPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const plan = planById(org.effectivePlan);
  const trialLeft = org.plan === "free" ? trialDaysLeft(org.trialEndsAt) : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <PageHeader
        title="YourBizz apps"
        sub="One login, one workspace, one customer record — every app your small company needs."
        action={
          <div className="flex items-center gap-2">
            <Badge tone="indigo">{plan.name} plan</Badge>
            {trialLeft > 0 && <Badge tone="green">Trial · {trialLeft}d left</Badge>}
          </div>
        }
      />
      {APP_GROUPS.map((group) => (
        <section key={group}>
          <h2 className="mb-3 text-xs font-bold uppercase tracking-widest text-slate-400">{group}</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {SUITE_APPS.filter((a) => a.group === group).map((app) => {
              const locked = !planAllowsApp(org.effectivePlan, app.id);
              return (
              <Link key={app.id} href={locked ? "/dashboard/billing" : app.href} className="group">
                <Card className="flex h-full items-start gap-4 p-5 transition group-hover:-translate-y-0.5 group-hover:border-indigo-200 group-hover:shadow-lg group-hover:shadow-indigo-900/5">
                  <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-sm ${app.tone}`}>
                    <Icon name={app.icon} className="h-5 w-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block font-bold text-slate-900">{app.name}</span>
                    <span className="mt-0.5 block text-sm leading-relaxed text-slate-500">{app.tagline}</span>
                    {locked && (
                      <span className="mt-1.5 inline-block">
                        <Badge tone="amber">
                          {planById(PLAN_APP_MIN_PLAN[app.id]).name} plan
                        </Badge>
                      </span>
                    )}
                  </span>
                </Card>
              </Link>
              );
            })}
          </div>
        </section>
      ))}
      <Card className="p-5">
        <p className="text-sm leading-relaxed text-slate-600">
          Everything shares the same workspace and roles, so a lead from a{" "}
          <Link href="/dashboard/forms" className="font-semibold text-indigo-600">Form</Link>{" "}
          becomes a CRM deal, then a Books invoice, then a Desk ticket — without
          re-typing customer details. Manage your plan in{" "}
          <Link href="/dashboard/billing" className="font-semibold text-indigo-600">Billing</Link>.
        </p>
      </Card>
    </div>
  );
}
