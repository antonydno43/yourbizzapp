import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader } from "@/components/ui";
import { PageBuilder } from "@/components/page-builder";

export default async function PageBuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const supabase = await createClient();
  const { data: page } = await supabase.from("pages").select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!page) notFound();
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <Link href="/dashboard/pages" className="text-sm font-medium text-emerald-800">← All pages</Link>
      <PageHeader title={page.title} sub={page.is_published ? "Live — changes save to the public page." : "Draft — publish from the Pages list when ready."} />
      <PageBuilder page={page} publicUrl={`/p/${org.orgSlug}/${page.slug}`} />
    </div>
  );
}
