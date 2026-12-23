import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader } from "@/components/ui";
import { PageBuilder } from "@/components/page-builder";
import { CreatedBanner } from "@/components/created-banner";
import { effectivePageTheme } from "@/lib/urbis/generate";
import { canManage } from "@/lib/org";

export default async function PageBuilderPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string; undo?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: page } = await supabase.from("pages").select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!page) notFound();
  if ((page as Record<string, unknown>).deleted_at)
    redirect("/dashboard/pages?error=That page is deleted — restore it from Recently deleted before editing.");
  const [{ data: forms }, { count: enquiries }, { data: siblings }, buildProject, customModules] = await Promise.all([
    // Full form summaries (id + fields) so the editor can link to
    // Forms and quick-edit the SAME record a section embeds.
    (async () => {
      const full = await supabase.from("web_forms")
        .select("id, name, slug, submit_label, fields, draft_fields, status, is_active")
        .eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(50)
        .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
      const rows = (full.data ?? (await supabase.from("web_forms")
        .select("id, name, slug, submit_label, fields, is_active")
        .eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(50)
        .then((r) => r.data ?? [], () => []))) as Record<string, unknown>[];
      return { data: rows
        .filter((f) => f.status !== "archived")
        .map((f) => {
          const fields = (Array.isArray(f.draft_fields) ? f.draft_fields
            : Array.isArray(f.fields) ? f.fields : []) as Record<string, unknown>[];
          return {
            id: String(f.id), name: String(f.name), slug: String(f.slug),
            submitLabel: (f.submit_label as string | null) ?? null,
            status: typeof f.status === "string" ? f.status : null,
            fields: fields.filter((x) => x && typeof x === "object").map((x) => ({
              id: String(x.id ?? ""), label: String(x.label ?? ""),
              type: String(x.type ?? "text"), required: x.required === true,
            })).filter((x) => x.id && x.label),
          };
        }) };
    })(),
    supabase.from("leads").select("id", { count: "exact", head: true })
      .eq("org_id", org.orgId).eq("page_id", id).then((r) => r, () => ({ count: 0 })),
    // All workspace pages (incl. this one + drafts, never deleted):
    // button link targets and the site-navigation menu in the editor.
    // deleted_at filter dropped only if the column does not exist yet.
    (async () => {
      const withDeleted = await supabase.from("pages")
        .select("id, slug, title, is_published, deleted_at")
        .eq("org_id", org.orgId).order("created_at").limit(100)
        .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
      if (withDeleted.data)
        return { data: (withDeleted.data as Record<string, unknown>[])
          .filter((r) => !r.deleted_at) };
      const err = (withDeleted as { error?: { message: string } | null }).error;
      if (!err || !/deleted_at|column|schema cache|PGRST204/i.test(err.message))
        return { data: [] };
      return supabase.from("pages").select("id, slug, title, is_published")
        .eq("org_id", org.orgId).order("created_at").limit(100)
        .then((r) => r, () => ({ data: [] }));
    })(),
    // The Urbis build project that produced this page, if any —
    // the canvas links back to it (history/versions live there).
    supabase.from("builder_projects").select("id, name")
      .eq("org_id", org.orgId).eq("page_id", id)
      .order("created_at", { ascending: false }).limit(1).maybeSingle()
      .then((r) => r.data ?? null, () => null),
    // Every published custom module of this workspace, so the block
    // palette can bind a live custom-module section to any of them
    // (previously only modules already named by a block were offered).
    (async () => {
      const full = await supabase.from("custom_modules")
        .select("name, slug, status").eq("org_id", org.orgId)
        .order("name").limit(100)
        .then((r) => r, () => ({ data: null }));
      const rows = (full.data ?? (await supabase.from("custom_modules")
        .select("name, slug").eq("org_id", org.orgId)
        .order("name").limit(100)
        .then((r) => r.data ?? [], () => []))) as Record<string, unknown>[];
      return rows
        .filter((m) => m.status == null || m.status === "published")
        .map((m) => ({ name: String(m.name), slug: String(m.slug) }))
        .filter((m) => m.name && m.slug);
    })(),
  ]);
  return (
    <div className="w-full space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Link href="/dashboard/pages" className="text-sm font-medium text-emerald-800">← All pages</Link>
        {buildProject && (
          <Link href={`/dashboard/studio/${buildProject.id}`}
            className="inline-flex items-center gap-1 rounded-full bg-[#eef6ee] px-3 py-1 text-[13px] font-semibold text-[#0b3820] ring-1 ring-[#b9dfc2] transition hover:bg-[#dcefe0]">
            Open build project{buildProject.name ? `: ${buildProject.name}` : ""} →
          </Link>
        )}
      </div>
      <PageHeader title={page.title}
        sub={page.is_published
          ? "Live — edits autosave to draft and go public only when you Publish."
          : "Draft — autosaves as you edit. Publish when ready."} />
      {sp.created === "1" && (
        <CreatedBanner kind="page" undoActionId={sp.undo} listHref="/dashboard/pages" />
      )}
      <PageBuilder canEdit={canManage(org.role)} page={{ ...page, theme: effectivePageTheme(page.theme, ((page as Record<string, unknown>).draft_design ?? (page as Record<string, unknown>).design) as Record<string, unknown> | null) }} publicUrl={`/p/${org.orgSlug}/${page.slug}`}
        forms={forms ?? []}
        customModules={customModules}
        siblings={(siblings ?? []) as { id: string; slug: string; title: string; is_published: boolean }[]}
        analytics={{ views: Number(page.views ?? 0), enquiries: enquiries ?? 0 }} />
    </div>
  );
}
