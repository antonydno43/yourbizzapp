import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { ensureDefaultPipeline } from "@/lib/pipeline-heal";
import { createDeal } from "../../actions";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";

export default async function NewDealPage({ searchParams }: { searchParams: Promise<{ pipeline?: string }> }) {
  const query = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  await ensureDefaultPipeline(org.orgId);
  const supabase = await createClient();
  const [{ data: stages }, { data: accounts }, { data: contacts }, { data: pipelines }] = await Promise.all([
    supabase.from("deal_stages").select("name, pipeline_id").eq("org_id", org.orgId).order("position")
      .then((r) => r, () => ({ data: null })),
    supabase.from("accounts").select("id, name").eq("org_id", org.orgId).order("name"),
    supabase.from("contacts").select("id, first_name, last_name").eq("org_id", org.orgId).order("first_name"),
    supabase.from("pipelines").select("id, name, is_default").eq("org_id", org.orgId).order("position")
      .then((r) => r, () => ({ data: null })),
  ]);
  const stageList = stages ?? (await supabase.from("deal_stages")
    .select("name").eq("org_id", org.orgId).order("position")).data ?? [];
  const defaultPipeline = (pipelines ?? []).find((p) => p.id === query.pipeline) ?? (pipelines ?? []).find((p) => p.is_default) ?? (pipelines ?? [])[0];
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="New deal" sub="Probability is set from the stage default automatically." />
      <Card className="p-6">
        <form action={createDeal} className="space-y-5">
          <Field label="Deal title"><input name="title" required placeholder="Acme Corp — Annual plan" className={inputCls} /></Field>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Account">
              <select name="account_id" className={inputCls} defaultValue="">
                <option value="">No account</option>
                {(accounts ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Contact">
              <select name="contact_id" className={inputCls} defaultValue="">
                <option value="">No contact</option>
                {(contacts ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
                ))}
              </select>
            </Field>
            {(pipelines ?? []).length > 0 && (
              <Field label="Pipeline">
                <select name="pipeline_id" className={inputCls} defaultValue={defaultPipeline?.id ?? ""}>
                  {(pipelines ?? []).map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.is_default ? " (default)" : ""}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Stage">
              <select name="stage" className={inputCls} defaultValue={stageList[0]?.name ?? "Qualification"}>
                {(pipelines ?? []).length > 0
                  ? (pipelines ?? []).map((p) => (
                      <optgroup key={p.id} label={p.name}>
                        {stageList.filter((s) => (s as { pipeline_id?: string }).pipeline_id === p.id)
                          .map((s) => <option key={`${p.id}-${s.name}`} value={s.name}>{s.name}</option>)}
                      </optgroup>
                    ))
                  : stageList.map((s) => (
                      <option key={s.name} value={s.name}>{s.name}</option>
                    ))}
              </select>
            </Field>
            <Field label="Next step">
              <input name="next_step" placeholder="Discovery call Thursday" className={inputCls} />
            </Field>
            <Field label="Territory">
              <input name="territory" placeholder="Tamil Nadu" className={inputCls} />
            </Field>
            <Field label="Value (₹)">
              <input name="amount_rupees" type="number" min={0} placeholder="250000" className={inputCls} />
            </Field>
            <Field label="Expected close date">
              <input name="expected_close_date" type="date" className={inputCls} />
            </Field>
          </div>
          <button className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-700">Create deal</button>
        </form>
      </Card>
    </div>
  );
}
