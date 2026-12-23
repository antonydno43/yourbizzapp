import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge } from "@/components/ui";

/** Campaigns depth strip: open the block builder / report per campaign. */
export async function CampaignsDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const { data: campaigns } = await supabase.from("campaigns")
    .select("id, name, type, status, sent_count, subject, subject_b")
    .eq("org_id", orgId).order("created_at", { ascending: false }).limit(30)
    .then((r) => r, () => ({ data: null }));
  const { data: members } = await supabase.from("campaign_members")
    .select("campaign_id, status, variant").limit(5000)
    .then((r) => r, () => ({ data: null }));
  const stats = new Map<string, { sent: number; opened: number; clicked: number }>();
  for (const m of members ?? []) {
    const row = stats.get(m.campaign_id) ?? { sent: 0, opened: 0, clicked: 0 };
    if (!["bounced", "complained"].includes(m.status)) row.sent++;
    if (m.status === "opened" || m.status === "clicked") row.opened++;
    if (m.status === "clicked") row.clicked++;
    stats.set(m.campaign_id, row);
  }
  return (
    <Card className="overflow-hidden">
      <div className="bg-gradient-to-r from-pink-600 via-rose-500 to-orange-500 px-5 py-4 text-white">
        <h2 className="font-bold">✉️ Email builder, segments & A/B sends</h2>
        <p className="text-sm text-white/85">
          Open a campaign to design blocks, pick a lead segment and split-test subjects.
        </p>
      </div>
      {(campaigns ?? []).length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-400">Create a campaign below, then open it here.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {(campaigns ?? []).map((c) => {
            const s = stats.get(c.id);
            return (
              <li key={c.id}>
                <Link href={`/dashboard/campaigns/${c.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-pink-50/50">
                  <span>
                    <span className="text-sm font-semibold text-slate-900">{c.name}</span>
                    <span className="ml-2 text-xs text-slate-400">
                      {c.subject ?? "no subject yet"}{c.subject_b ? ` · B: ${c.subject_b}` : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-2 text-xs">
                    {s && s.sent > 0 && (
                      <span className="font-semibold text-slate-600">
                        {s.sent} sent · {Math.round(s.opened / s.sent * 100)}% opened · {Math.round(s.clicked / s.sent * 100)}% clicked
                      </span>
                    )}
                    <Badge tone={c.status === "active" ? "green" : "slate"}>{c.status}</Badge>
                    <span className="font-bold text-pink-600">Open builder →</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
