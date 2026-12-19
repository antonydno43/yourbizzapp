import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, DoneErrorBanner } from "@/components/ui";
import { GuidedPageCreator } from "@/components/guided-page";
import { createPage, togglePublish, duplicatePage, deletePage, restorePage, createFromTemplate } from "./actions";

export default async function PagesPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string }> }) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const sp = await searchParams;
  const supabase = await createClient();
  // Full select (views/deleted_at need the Pages-pro migration); fall back
  // to the base columns so the list works before that migration too.
  type PageRow = { id: string; title: string; slug: string; theme: string; is_published: boolean; updated_at: string; views?: number; deleted_at?: string | null };
  const load = async (): Promise<{ pages: PageRow[]; error: { message: string; code?: string } | null }> => {
    const full = await supabase.from("pages")
      .select("id, title, slug, theme, is_published, updated_at, views, deleted_at").eq("org_id", org.orgId)
      .order("updated_at", { ascending: false });
    if (!full.error) return { pages: (full.data ?? []) as PageRow[], error: null };
    if (/views|deleted_at/.test(full.error.message)) {
      const base = await supabase.from("pages")
        .select("id, title, slug, theme, is_published, updated_at").eq("org_id", org.orgId)
        .order("updated_at", { ascending: false });
      return { pages: (base.data ?? []) as PageRow[], error: base.error };
    }
    return { pages: [], error: full.error };
  };
  let { pages: allPages, error } = await load();
  // Right after applying a migration, PostgREST's schema cache can lag a
  // few seconds and claim the table is missing. Retry once before alarming.
  if (error && /schema cache|PGRST205|does not exist/i.test(`${error.code ?? ""} ${error.message}`)) {
    await new Promise((r) => setTimeout(r, 1200));
    ({ pages: allPages, error } = await load());
  }
  const { data: enquiryRows } = await supabase.from("leads").select("page_id")
    .eq("org_id", org.orgId).not("page_id", "is", null).limit(5000)
    .then((r) => r, () => ({ data: [] }));
  const enquiriesByPage = new Map<string, number>();
  for (const r of (enquiryRows ?? []) as { page_id: string }[])
    enquiriesByPage.set(r.page_id, (enquiriesByPage.get(r.page_id) ?? 0) + 1);
  const pages = allPages.filter((p) => !p.deleted_at);
  const deleted = allPages.filter((p) => p.deleted_at);
  const tableMissing = !!error && /schema cache|PGRST205|42P01|does not exist|relation/i.test(`${error.code ?? ""} ${error.message}`);
  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title="Pages" sub="Your business website pages — built by blocks or by Urbis AI, connected to Forms, Inventory and CRM." />
      <DoneErrorBanner done={sp.done} error={sp.error} />
      {error && tableMissing && <Card><p className="text-sm text-amber-800">Pages table not found yet. If you just applied migration <b>20261218180000_urbis_ai_pages.sql</b>, wait ~30 seconds and refresh (Supabase schema cache). If you have not applied it, paste it in the Supabase SQL editor once. Everything else keeps working.</p></Card>}
      {error && !tableMissing && <Card><p className="text-sm text-red-800">Pages could not load: {error.message}{error.code ? ` (${error.code})` : ""}. This is not a missing migration — send this message to support/your admin.</p></Card>}
      {/* One universal Urbis input: page prompts go guided, every other
          intent hands off to the confirm card — no duplicate panel. */}
      <GuidedPageCreator orgName={org.orgName} />
      <Card>
        <form action={createPage} className="flex flex-wrap gap-2">
          <input name="title" required minLength={3} placeholder="New page title — e.g. Sri Salon" className="min-w-0 flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
          <button className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200">+ Create page</button>
        </form>
      </Card>
      {!pages.length && !error ? (
        <EmptyState icon="✦" title="No pages yet" sub="Create one above, or ask Urbis: “Create a page for my salon with services and prices”." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {pages.map((p) => (
            <Card key={p.id}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold text-slate-900">{p.title}</h3>
                <Badge tone={p.is_published ? "green" : "amber"}>{p.is_published ? "Live" : "Draft"}</Badge>
              </div>
              <p className="mt-1 truncate text-xs text-slate-500">/p/{org.orgSlug}/{p.slug} · {p.theme}{p.views != null ? ` · ${Number(p.views).toLocaleString("en-IN")} views · ${(enquiriesByPage.get(p.id) ?? 0).toLocaleString("en-IN")} enquiries` : ""}</p>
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
      <Card>
        <h3 className="font-semibold text-slate-900">Start from a template</h3>
        <p className="mt-1 text-sm text-slate-500">One click creates a draft with services, pricing, FAQ and enquiry form — edit, then publish.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {[["salon","💇 Salon / Spa"],["clinic","🩺 Clinic"],["agency","🚀 Agency"],["trader","🛍 Trader / Shop"],["restaurant","🍽 Restaurant"],["generic","✦ Generic business"]].map(([key, label]) => (
            <form key={key} action={createFromTemplate}>
              <input type="hidden" name="industry" value={key} />
              <input type="hidden" name="title" value={org.orgName} />
              <button className="rounded-full border border-[#e7dfd0] bg-white px-4 py-2 text-sm font-medium hover:border-emerald-700">{label}</button>
            </form>
          ))}
        </div>
      </Card>
      {deleted.length > 0 && (
        <Card>
          <h3 className="font-semibold text-slate-900">Recently deleted</h3>
          <div className="mt-2 space-y-2">
            {deleted.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-slate-600">{p.title} <span className="text-xs text-slate-400">/p/{org.orgSlug}/{p.slug}</span></span>
                <form action={restorePage}><input type="hidden" name="id" value={p.id} />
                  <button className="rounded-lg border px-3 py-1 font-medium">Restore</button></form>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
