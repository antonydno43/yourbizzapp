import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canManage, getOrgContext } from "@/lib/org";
import { PageHeader, Card, EmptyState, DoneErrorBanner } from "@/components/ui";
import { GuidedPageCreator } from "@/components/guided-page";
import { NewPageMenu } from "@/components/pages-list/new-page-menu";
import { PageCard, type PageCardData } from "@/components/pages-list/page-card";
import { TemplateGallery } from "@/components/pages-list/template-gallery";
import { createBlankPage, restorePage } from "./actions";

export default async function PagesPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string }> }) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const sp = await searchParams;
  const supabase = await createClient();
  // Full select (views/deleted_at/draft_* need the Pages-pro/canvas
  // migrations); fall back to base columns so the list — thumbnails
  // included, from live blocks — works before those migrations too.
  type PageRow = PageCardData & { deleted_at?: string | null };
  const load = async (): Promise<{ pages: PageRow[]; error: { message: string; code?: string } | null }> => {
    const full = await supabase.from("pages")
      .select("id, title, slug, theme, is_published, updated_at, views, deleted_at, blocks, draft_blocks, design, draft_design")
      .eq("org_id", org.orgId).order("updated_at", { ascending: false });
    if (!full.error) return { pages: (full.data ?? []) as unknown as PageRow[], error: null };
    if (/views|deleted_at|draft_blocks|draft_design|design/.test(full.error.message)) {
      const base = await supabase.from("pages")
        .select("id, title, slug, theme, is_published, updated_at, blocks").eq("org_id", org.orgId)
        .order("updated_at", { ascending: false });
      return { pages: (base.data ?? []) as unknown as PageRow[], error: base.error };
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
  const canEdit = canManage(org.role);
  const pages = allPages.filter((p) => !p.deleted_at);
  const deleted = allPages.filter((p) => p.deleted_at);
  const tableMissing = !!error && /schema cache|PGRST205|42P01|does not exist|relation/i.test(`${error.code ?? ""} ${error.message}`);
  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title="Pages"
        sub="Your business website pages — built by blocks or by Urbis AI, connected to Forms, Inventory and CRM."
        action={canEdit ? <NewPageMenu blankAction={createBlankPage} /> : undefined} />
      <DoneErrorBanner done={sp.done} error={sp.error} />
      {error && tableMissing && <Card><p className="text-sm text-amber-800">Pages table not found yet. If you just applied migration <b>20261218180000_urbis_ai_pages.sql</b>, wait ~30 seconds and refresh (Supabase schema cache). If you have not applied it, paste it in the Supabase SQL editor once. Everything else keeps working.</p></Card>}
      {error && !tableMissing && <Card><p className="text-sm text-red-800">Pages could not load: {error.message}{error.code ? ` (${error.code})` : ""}. This is not a missing migration — send this message to support/your admin.</p></Card>}
      {/* One universal Urbis input: page prompts go guided, every other
          intent hands off to the confirm card — no duplicate panel. */}
      {canEdit ? <GuidedPageCreator orgName={org.orgName} /> : (
        <Card><p className="text-sm text-slate-600">You have view-only access to Pages in this workspace — ask an owner, admin or manager to make changes.</p></Card>
      )}
      {!pages.length && !error ? (
        <EmptyState icon="globe" title="No pages yet"
          sub="Start blank, pick a template below, or ask Urbis: “Create a page for my salon with services and prices”."
          action={canEdit ? <NewPageMenu blankAction={createBlankPage} /> : undefined} />
      ) : pages.length > 0 && (
        <section>
          <h3 className="text-lg font-semibold text-slate-900">Your pages</h3>
          <p className="mt-1 text-sm text-slate-500">
            Preview is private to your workspace and works for drafts; View live opens the public page.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {pages.map((p) => (
              <PageCard key={p.id} page={p} orgSlug={org.orgSlug} canEdit={canEdit}
                enquiries={enquiriesByPage.get(p.id) ?? 0} />
            ))}
          </div>
        </section>
      )}
      {canEdit && <TemplateGallery orgName={org.orgName} />}
      {deleted.length > 0 && (
        <Card>
          <h3 className="font-semibold text-slate-900">Recently deleted</h3>
          <div className="mt-2 space-y-2">
            {deleted.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-slate-600">{p.title} <span className="text-xs text-slate-400">/p/{org.orgSlug}/{p.slug}</span></span>
                {canEdit && (
                <form action={restorePage}><input type="hidden" name="id" value={p.id} />
                  <button className="rounded-lg border px-3 py-1 font-medium">Restore</button></form>)}
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
