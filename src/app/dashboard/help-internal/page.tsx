import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Field, inputCls, DoneErrorBanner, EmptyState } from "@/components/ui";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy } from "@/lib/list-enhance";
import { SubmitButton } from "@/components/submit-button";
import { addWikiPage } from "../batch5-actions";
import { updateWikiPage, deleteWikiPage } from "../actions";

export default async function WikiPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; q?: string; sort?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: pages } = await supabase.from("wiki_pages")
    .select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(50)
    .then((r) => r, () => ({ data: null }));

  const allPages = pages ?? [];
  const filteredPages = sortBy(
    filterByQuery(allPages, params.q ?? "", (p) => [p.title, p.body]),
    (p) => (params.sort === "title" ? p.title : p.created_at),
    params.sort === "title" ? "asc" : "desc",
  );
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Team wiki"
        sub="SOPs, playbooks and internal knowledge for your workspace." />
      <DoneErrorBanner done={params.done} error={params.error} />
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
      {allPages.length > 0 && (
        <ListToolbar action="/dashboard/help-internal" q={params.q} placeholder="Search wiki titles and content…"
          sort={{ value: params.sort, options: [{ value: "", label: "newest first" }, { value: "title", label: "title A–Z" }] }}
          resultCount={filteredPages.length} totalCount={allPages.length} noun="wiki pages" />
      )}
      {allPages.length === 0 ? (
        <Card><EmptyState icon="edit" title="No wiki pages yet"
          sub="Write your first SOP or playbook above — refund policy, onboarding checklist, how you handle a complaint." /></Card>
      ) : filteredPages.length === 0 ? (
        <NoResults noun="wiki pages" clearHref="/dashboard/help-internal" />
      ) : (
      <div className="space-y-4">
        {filteredPages.map((p) => (
          <Card key={p.id} className="p-5">
            <h3 className="font-bold text-slate-900">{p.title}</h3>
            {p.body && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">{p.body}</p>}
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-semibold text-indigo-700">Edit page</summary>
              <form action={updateWikiPage.bind(null, p.id)} className="mt-3 grid gap-3">
                <Field label="Title"><input name="title" required defaultValue={p.title} className={inputCls} /></Field>
                <Field label="Content"><textarea name="body" rows={4} defaultValue={p.body ?? ""} className={inputCls} /></Field>
                <div><button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save page</button></div>
              </form>
              <details className="mt-3">
                <summary className="cursor-pointer text-xs font-semibold text-red-600">Delete page</summary>
                <form action={deleteWikiPage.bind(null, p.id)} className="mt-2">
                  <p className="text-sm text-slate-600">Are you sure? This permanently deletes “{p.title}”.</p>
                  <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, delete page</button>
                </form>
              </details>
            </details>
          </Card>
        ))}
      </div>
      )}
    </div>
  );
}
