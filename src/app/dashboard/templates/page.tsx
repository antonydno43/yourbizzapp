import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge } from "@/components/ui";
import { applyTemplate } from "../phase3-actions";
import { SubmitButton } from "@/components/submit-button";

const TEMPLATES = [
  {
    key: "salon",
    name: "Salon & spa",
    detail: "Appointment reminders, price-list replies and a win-back email sequence.",
  },
  {
    key: "clinic",
    name: "Clinic & healthcare",
    detail: "Report-ready and follow-up replies plus a care follow-up sequence.",
  },
  {
    key: "agency",
    name: "Agency & services",
    detail: "Proposal and kickoff replies plus a 3-step nurture sequence.",
  },
  {
    key: "trader",
    name: "Trader & distribution",
    detail: "Payment and dispatch replies plus a re-order reminder sequence.",
  },
];

export default async function TemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const { data: seqs } = await supabase.from("sequences").select("name")
    .eq("org_id", org.orgId).then((r) => r, () => ({ data: null }));
  const appliedNames = new Set((seqs ?? []).map((s) => s.name));
  const SEQ_NAME: Record<string, string> = {
    salon: "Salon win-back", clinic: "Clinic follow-up",
    agency: "Agency nurture", trader: "Trader re-order",
  };
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title="Templates gallery"
        sub="Industry starter packs that seed your existing Desk canned replies and email sequences — edit them freely afterwards."
      />
      {params.done && (
        <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        {TEMPLATES.map((t) => (
          <Card key={t.key} className="p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-bold text-slate-900">{t.name}</h2>
              <Badge tone="indigo">starter pack</Badge>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">{t.detail}</p>
            {appliedNames.has(SEQ_NAME[t.key]) ? (
              <p className="mt-4 text-sm font-semibold text-emerald-700">
                Applied ✓ — replies in <Link href="/dashboard/cases" className="underline">Desk</Link>,
                sequence in <Link href="/dashboard/sequences" className="underline">Cadences</Link>
              </p>
            ) : (
              <form action={applyTemplate} className="mt-4">
                <input type="hidden" name="template" value={t.key} />
                <SubmitButton pendingText="Applying…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Apply {t.name} pack
                </SubmitButton>
              </form>
            )}
          </Card>
        ))}
      </div>
      <p className="text-xs text-slate-400">
        Each pack applies once per workspace — applying again does nothing and never duplicates.
      </p>
    </div>
  );
}
