/**
 * One page in the Pages list: thumbnail (hero image, else a themed
 * mini-preview of the hero), title, Live/Draft badge, public URL,
 * views/enquiries, and Edit / Preview / View live / Publish /
 * Duplicate / Delete. Preview always opens the private draft preview
 * (never 404s for drafts); "View live" only appears when published,
 * since the public URL 404s until then.
 */
import Link from "next/link";
import { Badge } from "@/components/ui";
import { Icon } from "@/components/icons";
import { PageCardActions } from "./page-card-actions";
import { PAGE_THEMES, resolveDesign, type PageBlock, type PageDesign } from "@/lib/urbis/generate";
import { PageImg } from "@/components/public-page/PageImg";

export interface PageCardData {
  id: string; title: string; slug: string; theme: string;
  is_published: boolean; updated_at: string;
  views?: number; blocks?: PageBlock[] | null;
  draft_blocks?: PageBlock[] | null; design?: PageDesign | null;
  draft_design?: PageDesign | null;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function Thumbnail({ page }: { page: PageCardData }) {
  const blocks = (page.draft_blocks ?? page.blocks ?? []).filter((b) => !b.hidden);
  const hero = blocks.find((b) => b.type === "hero");
  const image = str(hero?.image)
    || (Array.isArray(hero?.images) ? str(hero.images[0]) : "")
    || str(blocks.find((b) => str(b.image))?.image);
  const d = resolveDesign(page.theme, page.draft_design ?? page.design);
  if (image) {
    return (
      <div className="relative aspect-[16/10] overflow-hidden"
        style={{ background: `linear-gradient(135deg, ${d.primary}, ${d.accent})` }}>
        {/* PageImg hides a broken/blocked URL and shows the themed
            gradient placeholder — never a broken icon or letter tile. */}
        <PageImg src={image} alt="" primary={d.primary} accent={d.accent}
          className="absolute inset-0 h-full w-full" />
        <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/60 to-transparent px-4 pb-2.5 pt-8 text-sm font-bold text-white"
          style={{ fontFamily: d.headingFont }}>
          {str(hero?.heading) || page.title}
        </span>
      </div>
    );
  }
  // Themed mini-preview: browser chrome + hero mock in the page's theme.
  const themeLabel = PAGE_THEMES[page.theme as keyof typeof PAGE_THEMES]?.label ?? page.theme;
  return (
    <div className="aspect-[16/10] overflow-hidden" style={{ background: d.bg, color: d.text }} aria-label={`${themeLabel} theme preview`}>
      <div className="flex items-center gap-1.5 border-b border-black/5 px-3 py-2">
        <span className="h-2 w-2 rounded-full bg-black/15" /><span className="h-2 w-2 rounded-full bg-black/15" /><span className="h-2 w-2 rounded-full bg-black/15" />
        <span className="ml-2 h-2.5 w-24 rounded-full bg-black/10" />
      </div>
      <div className="px-4 pt-3">
        <p className="line-clamp-2 text-base font-bold leading-snug" style={{ fontFamily: d.headingFont }}>
          {str(hero?.heading) || page.title}
        </p>
        {str(hero?.sub) && <p className="mt-1 line-clamp-1 text-xs" style={{ color: d.muted }}>{str(hero?.sub)}</p>}
        <span className="mt-2.5 inline-block px-3 py-1 text-[11px] font-semibold"
          style={{ background: d.button, color: d.buttonText, borderRadius: d.radius }}>
          {str(hero?.cta) || "Enquire now"}
        </span>
        {!blocks.length && <p className="mt-2 text-xs" style={{ color: d.muted }}>Blank page — no sections yet</p>}
      </div>
    </div>
  );
}

function editedAgo(iso: string): string {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function PageCard({ page, orgSlug, enquiries, canEdit = true }: {
  page: PageCardData; orgSlug: string; enquiries: number; canEdit?: boolean;
}) {
  const publicPath = `/p/${orgSlug}/${page.slug}`;
  return (
    <article className="flex flex-col overflow-hidden rounded-3xl border border-[#e7dfd0] bg-white shadow-sm transition hover:shadow-md">
      <Link href={`/dashboard/pages/${page.id}`} aria-label={`Edit ${page.title}`}>
        <Thumbnail page={page} />
      </Link>
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 truncate font-semibold text-slate-900" title={page.title}>{page.title}</h3>
          <Badge tone={page.is_published ? "green" : "amber"}>{page.is_published ? "Live" : "Draft"}</Badge>
        </div>
        <p className="mt-1 truncate text-xs text-slate-500" title={publicPath}>
          {publicPath}{page.is_published ? "" : " · not public yet"}
        </p>
        <p className="mt-3 flex flex-wrap gap-1.5 text-xs font-medium text-slate-600">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1">
            <Icon name="eye" className="h-3.5 w-3.5" /> {Number(page.views ?? 0).toLocaleString("en-IN")} views</span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1">
            <Icon name="email" className="h-3.5 w-3.5" /> {enquiries.toLocaleString("en-IN")} enquiries</span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1">
            <Icon name="clock" className="h-3.5 w-3.5" /> Edited {editedAgo(page.updated_at)}</span>
        </p>
        <PageCardActions id={page.id} title={page.title} canEdit={canEdit}
          isPublished={page.is_published} publicPath={publicPath} />
      </div>
    </article>
  );
}
