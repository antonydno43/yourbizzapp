import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Btn, Card, EmptyState } from "@/components/ui";
import { DealsBoard } from "./board";
import { forecastPipeline } from "@/lib/ai-engine";
import { inrShort } from "@/lib/utils";

export default async function DealsPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: stages }, { data: deals }] = await Promise.all([
    supabase.from("deal_stages").select("name, is_closed_won, is_closed_lost").eq("org_id", org.orgId).order("position"),
    supabase
      .from("deals")
      .select("id, title, amount_paise, probability, stage, expected_close_date, updated_at, accounts(name), contacts(first_name, last_name)")
      .eq("org_id", org.orgId)
      .order("created_at", { ascending: false })
      .limit(500),
  ]);

  const wonStage = (stages ?? []).find((s) => s.is_closed_won)?.name;
  const lostStage = (stages ?? []).find((s) => s.is_closed_lost)?.name;
  const openDeals = (deals ?? []).filter((d) => d.stage !== wonStage && d.stage !== lostStage);
  const forecast = forecastPipeline(openDeals);

  return (
    <div className="mx-auto max-w-[1400px] space-y-6">
      <PageHeader
        title="Deals"
        sub={`${(deals ?? []).length} deals · ${inrShort(forecast.total)} open · ${inrShort(forecast.weighted)} weighted forecast`}
        action={<Btn href="/dashboard/deals/new">+ New deal</Btn>}
      />
      {(stages ?? []).length === 0 ? (
        <Card>
          <EmptyState
            icon="deals"
            title="No pipeline stages yet"
            sub="Your workspace seeds a default pipeline on creation. If this is empty, add stages in Settings."
            action={<Btn href="/dashboard/deals/new">+ New deal</Btn>}
          />
        </Card>
      ) : (
        <DealsBoard
          stages={(stages ?? []) as { name: string; is_closed_won: boolean; is_closed_lost: boolean }[]}
          deals={(deals ?? []) as unknown as Parameters<typeof DealsBoard>[0]["deals"]}
        />
      )}
      <p className="text-xs text-slate-400">
        Tip: drag a card between columns to change its stage — probability updates automatically, and won/lost workflows fire.
      </p>
    </div>
  );
}
