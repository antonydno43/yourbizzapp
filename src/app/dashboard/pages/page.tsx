import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, DoneErrorBanner } from "@/components/ui";
import { UrbisPanel } from "@/components/urbis";
import { createPage, togglePublish, duplicatePage, deletePage } from "./actions";

export default async function PagesPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string }> }) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: pages, error } = await supabase.from("pages")
    .select("id, title, slug, theme, is_published, updated_at").eq("org_id", org.orgId)
    .order("updated_at", { ascending: false });
  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title="Pages" sub="Your business website pages — built by blocks or by Urbis AI, connected to Forms, Inventory and CRM." />
      <DoneErrorBanner done={sp.done} error={sp.error} />
      {error && <Card><p className="text-sm text-amber-800">Pages need migration <b>20261218180000_urbis_ai_pages.sql</b> applied in Supabase (one paste). Everything else keeps working.</p></Card>}
      <UrbisPanel compact />
      <Card>
        <form action={createPage} className="flex flex-wrap gap-2">
          <input name="title" placeholder="New page title — e.g. Sri Salon" className="min-w-0 flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
          <button className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200">+ Create page</button>
        </form>
      </Card>
      {!pages?.length && !error ? (
        <EmptyState icon="✦" title="No pages yet" sub="Create one above, or ask Urbis: “Create a page for my salon with services and prices”." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {(pages ?? []).map((p) => (
            <Card key={p.id}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold text-slate-900">{p.title}</h3>
                <Badge tone={p.is_published ? "green" : "amber"}>{p.is_published ? "Live" : "Draft"}</Badge>
              </div>
              <p className="mt-1 truncate text-xs text-slate-500">/p/{org.orgSlug}/{p.slug} · {p.theme}</p>
              <div className="mt-4 flex flex-wrap gap-2 text-sm">
                <Link href={`/dashboard/pages/${p.id}`} className="rounded-lg bg-emerald-900 px-3 py-1.5 font-semibold text-yellow-200">Edit</Link>
                <a href={`/p/${org.orgSlug}/${p.slug}`} target="_blank" rel="noreferrer" className="rounded-lg border px-3 py-1.5 font-medium">View ↗</a>
                <form action={togglePublish}><input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="publish" value={p.is_published ? "0" : "1"} />
                  <button className="rounded-lg border px-3 py-1.5 font-medium">{p.is_published ? "Unpublish" : "Publish"}</button></form>
                <form action={duplicatePage}><input type="hidden" name="id" value={p.id} />
                  <button className="rounded-lg border px-3 py-1.5 font-medium">Duplicate</button></form>
                <form action={deletePage}><input type="hidden" name="id" value={p.id} />
                  <button className="rounded-lg border border-red-200 px-3 py-1.5 font-medium text-red-700">Delete</button></form>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
