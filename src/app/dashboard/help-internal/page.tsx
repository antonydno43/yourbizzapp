import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { addWikiPage } from "../batch5-actions";

export default async function WikiPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: pages } = await supabase.from("wiki_pages")
    .select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(50)
    .then((r) => r, () => ({ data: null }));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Team wiki"
        sub="SOPs, playbooks and internal knowledge for your workspace." />
      {params.done && (
        <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{params.done}</p>
      )}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New page</h2>
        <form action={addWikiPage} className="mt-4 grid gap-3">
          <Field label="Title"><input name="title" required placeholder="How we handle refunds" className={inputCls} /></Field>
          <Field label="Content"><textarea name="body" rows={4} className={inputCls} /></Field>
          <div>
            <SubmitButton pendingText="Saving…"
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Publish to wiki
            </SubmitButton>
          </div>
        </form>
      </Card>
      <div className="space-y-4">
        {(pages ?? []).map((p) => (
          <Card key={p.id} className="p-5">
            <h3 className="font-bold text-slate-900">{p.title}</h3>
            {p.body && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">{p.body}</p>}
          </Card>
        ))}
      </div>
    </div>
  );
}
