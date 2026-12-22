import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Card, Badge } from "@/components/ui";
import { pagesWithBlockTypes } from "@/lib/cross-app-embeds";
import { loadEmbedPages } from "@/lib/cross-app-embeds-server";

/**
 * "Shown on your website" back-link card for the app that owns the
 * records a Pages section embeds (Inventory menu/products, Desk
 * support/FAQ, Campaigns newsletter, Settings testimonials). Lists
 * the pages embedding them with links into the page editor — the
 * reverse of the Pages panel's "edit in <app>" link. Renders nothing
 * when no page embeds these blocks.
 */
export async function EmbeddedOnPages({ supabase, orgId, orgSlug, blockTypes, note }: {
  supabase: SupabaseClient;
  orgId: string;
  orgSlug: string;
  blockTypes: string[];
  note: string;
}) {
  const pages = pagesWithBlockTypes(
    await loadEmbedPages(supabase, orgId), blockTypes);
  if (!pages.length) return null;
  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Shown on your website</h2>
      <p className="mt-1 text-sm text-slate-500">{note}</p>
      <ul className="mt-3 space-y-2 text-sm">
        {pages.map((pg) => (
          <li key={pg.id} className="flex flex-wrap items-center gap-2">
            <Link href={pg.editorHref}
              className="font-semibold text-emerald-800 underline">
              {pg.title} — edit page →
            </Link>
            <Badge tone={pg.live ? "green" : "amber"}>
              {pg.live ? "live on page" : "in page draft"}
            </Badge>
            {pg.isPublished && pg.slug && (
              <a href={`/p/${orgSlug}/${pg.slug}`} target="_blank" rel="noreferrer"
                className="text-slate-500 underline">View live page ↗</a>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
