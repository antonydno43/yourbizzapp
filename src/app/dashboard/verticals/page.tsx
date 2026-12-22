import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { VerticalsDepth } from "@/components/depth3/verticals-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner, EmptyState } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { addVerticalRecord } from "../batch5-actions";
import { inr } from "@/lib/utils";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy, distinctValues, dueState } from "@/lib/list-enhance";

const VERTICALS: Record<string, string[]> = {
  education: ["admission", "fee", "batch", "exam", "alumni"],
  real_estate: ["property", "site_visit", "booking", "rental", "maintenance"],
  manufacturing: ["work_order", "job_card", "maintenance", "quality", "dispatch"],
  logistics: ["trip", "vehicle_doc", "fuel", "consignment", "pod"],
  retail: ["offer", "gift_card", "loyalty", "franchise"],
  services: ["package", "membership", "queue_token", "class"],
  general: ["record"],
};

export default async function VerticalsPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; q?: string; vertical?: string; kind?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: records } = await supabase.from("vertical_records")
    .select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(100)
    .then((r) => r, () => ({ data: null }));

  const allRecords = records ?? [];
  const verticalCounts = countBy(allRecords, (r) => r.vertical);
  const kindOptions = distinctValues(allRecords, (r) => r.kind);
  const filteredRecords = filterByQuery(allRecords, params.q ?? "", (r) => [r.title, r.detail, r.vertical, r.kind])
    .filter((r) => (!params.vertical || r.vertical === params.vertical) && (!params.kind || r.kind === params.kind));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Industry verticals"
        sub="Education, real estate, manufacturing, logistics, retail and services records — one flexible register per industry." />
      <DoneErrorBanner done={params.done} error={params.error} />
      <VerticalsDepth orgId={org.orgId} />
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Add record</h2>
        <form action={addVerticalRecord} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Industry">
            <select name="vertical" className={inputCls} defaultValue="education">
              {Object.keys(VERTICALS).map((v) => (
                <option key={v} value={v}>{v.replace("_", " ")}</option>
              ))}
            </select>
          </Field>
          <Field label="Kind">
            <input name="kind" required placeholder="admission / property / work_order / trip…"
              className={inputCls} list="vertical-kinds" />
            <datalist id="vertical-kinds">
              {Object.values(VERTICALS).flat().map((k) => <option key={k} value={k} />)}
            </datalist>
          </Field>
          <Field label="Title"><input name="title" required placeholder="Class 10 admission — Priya" className={inputCls} /></Field>
          <Field label="Amount (₹, optional)"><input name="amount_rupees" type="number" min={0} className={inputCls} /></Field>
          <Field label="Detail"><input name="detail" className={inputCls} /></Field>
          <Field label="Due date"><input name="due_date" type="date" className={inputCls} /></Field>
          <div className="sm:col-span-2">
            <SubmitButton pendingText="Saving…"
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save record
            </SubmitButton>
          </div>
        </form>
      </Card>
      {allRecords.length > 0 && (
        <ListToolbar action="/dashboard/verticals" q={params.q} placeholder="Search records by title or detail…"
          filters={[
            { name: "vertical", label: "Industry", value: params.vertical, options: [...verticalCounts].map(([v, n]) => ({ value: v, label: `${v.replace("_", " ")} (${n})` })) },
            { name: "kind", label: "Kind", value: params.kind, options: kindOptions.map((k) => ({ value: k, label: k.replace("_", " ") })) },
          ]}
          resultCount={filteredRecords.length} totalCount={allRecords.length} noun="records" />
      )}
      {allRecords.length > 0 && filteredRecords.length === 0 ? (
        <NoResults noun="records" clearHref="/dashboard/verticals" />
      ) : (
      <Card className="divide-y divide-slate-100">
        {filteredRecords.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-sm">
            <span className="text-slate-700">
              <b className="text-slate-900">{r.title}</b>
              {r.detail ? ` · ${r.detail}` : ""}
              {r.due_date ? ` · due ${r.due_date}` : ""}
            </span>
            <span className="flex items-center gap-2">
              {dueState(r.due_date) === "overdue" && <Badge tone="red">overdue</Badge>}
              {dueState(r.due_date) === "today" && <Badge tone="amber">due today</Badge>}
              <Badge tone="indigo">{r.vertical.replace("_", " ")}</Badge>
              <Badge tone="slate">{r.kind}</Badge>
              {r.amount_paise > 0 && <b>{inr(r.amount_paise)}</b>}
            </span>
          </div>
        ))}
        {allRecords.length === 0 && (
          <EmptyState icon="grid" title="No vertical records yet"
            sub="Admissions, properties, work orders and trips all live here — add your first record above." />
        )}
      </Card>
      )}
    </div>
  );
}
