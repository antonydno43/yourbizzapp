import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader } from "@/components/ui";
import { PageBuilder } from "@/components/page-builder";
import { CreatedBanner } from "@/components/created-banner";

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
  const [{ data: forms }, { count: enquiries }] = await Promise.all([
    supabase.from("web_forms").select("name, slug").eq("org_id", org.orgId).eq("is_active", true)
      .order("created_at", { ascending: false }).limit(50).then((r) => r, () => ({ data: [] })),
    supabase.from("leads").select("id", { count: "exact", head: true })
      .eq("org_id", org.orgId).eq("page_id", id).then((r) => r, () => ({ count: 0 })),
  ]);
  return (
    <div className="w-full space-y-3">
      <Link href="/dashboard/pages" className="text-sm font-medium text-emerald-800">← All pages</Link>
      <PageHeader title={page.title}
        sub={page.is_published
          ? "Live — edits autosave to draft and go public only when you Publish."
          : "Draft — autosaves as you edit. Publish when ready."} />
      {sp.created === "1" && (
        <CreatedBanner kind="page" undoActionId={sp.undo} listHref="/dashboard/pages" />
      )}
      <PageBuilder page={page} publicUrl={`/p/${org.orgSlug}/${page.slug}`}
        forms={(forms ?? []) as { name: string; slug: string }[]}
        analytics={{ views: Number(page.views ?? 0), enquiries: enquiries ?? 0 }} />
    </div>
  );
}
