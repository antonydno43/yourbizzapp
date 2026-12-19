import { redirect } from "next/navigation";

/**
 * One AI: build projects live on the Urbis AI page now
 * (/dashboard/ai#projects). This route stays only as a redirect so old
 * links/bookmarks — and any done/error banners aimed here — land in the
 * right place. Project detail pages (/dashboard/studio/<id>) are
 * unaffected.
 */
export default async function StudioPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const q = new URLSearchParams();
  if (sp.done) q.set("done", sp.done);
  if (sp.error) q.set("error", sp.error);
  const qs = q.toString();
  redirect(`/dashboard/ai${qs ? `?${qs}` : ""}#projects`);
}
