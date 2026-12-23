import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card } from "@/components/ui";
import { CampaignBuilder } from "@/components/campaign-builder";
import type { CampaignBlock } from "@/lib/campaign-blocks";

export default async function CampaignDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data: campaign } = await supabase.from("campaigns")
    .select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!campaign) notFound();
  const { data: members } = await supabase.from("campaign_members")
    .select("status, variant").eq("campaign_id", id).limit(5000)
    .then((r) => r, () => ({ data: null }));
  const variantStats = (variant: string) => {
    const rows = (members ?? []).filter((m) => (m.variant ?? "a") === variant);
    const sent = rows.filter((m) => !["bounced", "complained"].includes(m.status)).length;
    const opened = rows.filter((m) => ["opened", "clicked"].includes(m.status)).length;
    const clicked = rows.filter((m) => m.status === "clicked").length;
    return { sent, opened, clicked };
  };
  const a = variantStats("a");
  const b = variantStats("b");

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={campaign.name}
        sub="Block email builder · segment · A/B subject split · report"
        action={<Link href="/dashboard/campaigns"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
          ← Campaigns</Link>} />
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}

      {(a.sent > 0 || b.sent > 0) && (
        <div className="grid gap-4 sm:grid-cols-2">
          {[
            { label: `Variant A — ${campaign.subject ?? ""}`, s: a, tone: "from-pink-600 to-rose-500" },
            { label: `Variant B — ${campaign.subject_b ?? "not used"}`, s: b, tone: "from-indigo-600 to-violet-600" },
          ].map(({ label, s, tone }) => (
            <div key={label} className={`rounded-3xl bg-gradient-to-br ${tone} p-5 text-white shadow-lg`}>
              <p className="truncate text-xs font-bold uppercase tracking-widest text-white/80">{label}</p>
              <p className="mt-2 text-3xl font-extrabold">
                {s.sent > 0 ? `${Math.round(s.opened / s.sent * 100)}%` : "—"}
                <span className="ml-2 text-sm font-semibold text-white/85">open rate</span>
              </p>
              <p className="text-sm text-white/90">
                {s.sent} sent · {s.opened} opened · {s.clicked} clicked
                {s.sent > 0 && ` · ${Math.round(s.clicked / s.sent * 100)}% CTR`}
              </p>
            </div>
          ))}
        </div>
      )}

      {(a.sent > 0 || b.sent > 0) && (
        <p className="text-xs text-slate-400">
          Opens, clicks, bounces and complaints are recorded from Resend
          delivery events (webhook) — they stay at zero until open/click
          tracking is enabled on the sending domain in Resend and the
          webhook secret is configured.
        </p>
      )}

      <Card className="p-5">
        <CampaignBuilder
          campaignId={id}
          initialBlocks={(Array.isArray(campaign.blocks) ? campaign.blocks : []) as CampaignBlock[]}
          subject={campaign.subject ?? ""}
          subjectB={campaign.subject_b ?? ""}
          split={campaign.ab_split_percent ?? 50}
          segment={(campaign.segment ?? {}) as { source?: string; status?: string; min_score?: number }}
          orgName={org.orgName}
        />
      </Card>
    </div>
  );
}
