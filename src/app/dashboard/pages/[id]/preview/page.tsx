import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import type { PageBlock, PageDesign } from "@/lib/urbis/generate";
import { effectivePageTheme } from "@/lib/urbis/generate";
import { PreviewBlocks } from "./render-blocks";

export const metadata: Metadata = {
  title: "Page preview — private",
  robots: { index: false, follow: false },
};

/**
 * Authenticated draft preview: /dashboard/pages/[id]/preview
 * Renders the DRAFT blocks (draft_blocks ?? blocks) for a signed-in
 * member of the owning workspace — no publish needed, so Preview
 * never 404s for drafts. The public URL stays the only public copy;
 * this link is private to the workspace (another workspace's page id
 * 404s here, exactly like the editor).
 */
export default async function PagePreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const supabase = await createClient();
  const { data: page } = await supabase.from("pages").select("*")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!page) notFound();
  const row = page as Record<string, unknown>;
  if (row.deleted_at)
    redirect("/dashboard/pages?error=That page is deleted — restore it from Recently deleted before previewing.");
  const blocks = ((row.draft_blocks ?? row.blocks ?? []) as PageBlock[]);
  const design = (row.draft_design ?? row.design ?? null) as PageDesign | null;
  const [{ data: testimonials }, { data: products }, { data: siblings }, { data: forms }] = await Promise.all([
    supabase.from("testimonials").select("customer_name, quote")
      .eq("org_id", org.orgId).eq("approved", true).limit(6)
      .then((r) => r, () => ({ data: [] })),
    supabase.from("products").select("name, price_paise, description")
      .eq("org_id", org.orgId).eq("active", true).limit(12)
      .then((r) => r, () => ({ data: [] })),
    // Sibling pages (drafts too, never deleted) so preview
    // nav/buttons navigate page-to-page like the published site.
    (async () => {
      const withDeleted = await supabase.from("pages")
        .select("id, slug, title, deleted_at")
        .eq("org_id", org.orgId).limit(100)
        .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
      if (withDeleted.data)
        return { data: (withDeleted.data as Record<string, unknown>[])
          .filter((r) => !r.deleted_at) };
      const err = (withDeleted as { error?: { message: string } | null }).error;
      if (!err || !/deleted_at|column|schema cache|PGRST204/i.test(err.message))
        return { data: [] };
      return supabase.from("pages").select("id, slug, title")
        .eq("org_id", org.orgId).limit(100)
        .then((r) => r, () => ({ data: [] }));
    })(),
    supabase.from("web_forms").select("slug")
      .eq("org_id", org.orgId).eq("is_active", true).limit(100)
      .then((r) => r, () => ({ data: [] })),
  ]);
  const live = !!row.is_published && !row.deleted_at;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-3xl border border-amber-200 bg-amber-50 px-5 py-3.5">
        <p className="min-w-0 flex-1 basis-64 text-sm text-amber-900">
          <b>Private preview</b> — only your workspace can see this link.{" "}
          {live
            ? "You're viewing the latest draft; the live page updates when you publish."
            : "This page is a draft and not public yet — publish it to get a shareable link."}{" "}
          Preview visits do not count in Analytics — only public visits to the published page do.
        </p>
        <Link href={`/dashboard/pages/${id}`}
          className="rounded-lg bg-emerald-900 px-3.5 py-1.5 text-sm font-semibold text-yellow-200">Edit page</Link>
        {live && (
          <a href={`/p/${org.orgSlug}/${String(row.slug)}`} target="_blank" rel="noreferrer"
            className="rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-sm font-medium">View live ↗</a>
        )}
        <Link href="/dashboard/pages"
          className="rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-sm font-medium">← All pages</Link>
      </div>
      <div className="overflow-hidden rounded-3xl border border-[#e7dfd0] shadow-sm">
        <PreviewBlocks
          blocks={blocks}
          title={String(row.title ?? "Untitled page")}
          brand={org.orgName}
          themeKey={effectivePageTheme(row.theme, design as Record<string, unknown> | null)}
          design={design}
          testimonials={(testimonials ?? []) as { customer_name: string; quote: string }[]}
          products={(products ?? []) as { name: string; price_paise: number; description: string | null }[]}
          orgSlug={org.orgSlug} currentSlug={String(row.slug ?? "")}
          siblings={(siblings ?? []) as { id: string; slug: string; title: string }[]}
          formSlugs={((forms ?? []) as { slug: string }[]).map((f) => f.slug)}
        />
      </div>
    </div>
  );
}
