import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui";
import { inr } from "@/lib/utils";

const PLAYBOOKS = [
  { key: "education", icon: "🎓", name: "Education", kinds: "Admissions · Fees · Batches · Exams" },
  { key: "real_estate", icon: "🏠", name: "Real estate", kinds: "Site visits · Bookings · Agreements · Possession" },
  { key: "manufacturing", icon: "🏭", name: "Manufacturing", kinds: "Work orders · QC · Dispatch · Job cards" },
  { key: "logistics", icon: "🚚", name: "Logistics", kinds: "Trips · LR/consignments · POD · Fuel" },
  { key: "retail", icon: "🛍️", name: "Retail", kinds: "Orders · Returns · Loyalty · Stock counts" },
  { key: "services", icon: "🛠️", name: "Services", kinds: "Jobs · AMC contracts · Visits · Renewals" },
] as const;

/** Verticals depth: industry playbooks with live record/value counts. */
export async function VerticalsDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const { data: records } = await supabase.from("vertical_records")
    .select("vertical, status, amount_paise").eq("org_id", orgId).limit(3000)
    .then((r) => r, () => ({ data: null }));
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {PLAYBOOKS.map((playbook) => {
        const rows = (records ?? []).filter((r) => r.vertical === playbook.key);
        const open = rows.filter((r) => r.status === "open").length;
        const value = rows.reduce((s, r) => s + (r.amount_paise ?? 0), 0);
        return (
          <Card key={playbook.key} className="p-5 transition hover:-translate-y-0.5 hover:shadow-lg">
            <p className="text-3xl">{playbook.icon}</p>
            <h2 className="mt-2 font-bold text-slate-900">{playbook.name}</h2>
            <p className="mt-0.5 text-xs text-slate-500">{playbook.kinds}</p>
            <p className="mt-3 text-sm">
              <b>{rows.length}</b> records · <b>{open}</b> open · <b>{inr(value)}</b> value
            </p>
          </Card>
        );
      })}
    </div>
  );
}
