/**
 * Server-side loader for cross-app embed back-links: the workspace's
 * pages (live + draft blocks) so Forms / Inventory / Desk / Campaigns /
 * Settings can list "shown on these pages" with editor links.
 * Org-scoped through the caller's RLS client; degrades column-by-column
 * pre-migration and returns [] rather than crashing the host page.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmbedPage } from "./cross-app-embeds";

export async function loadEmbedPages(
  supabase: SupabaseClient, orgId: string,
): Promise<EmbedPage[]> {
  const attempts = [
    "id, title, slug, is_published, blocks, draft_blocks, connected_form_slug",
    "id, title, slug, is_published, blocks, draft_blocks",
    "id, title, slug, is_published, blocks",
  ];
  for (const cols of attempts) {
    const { data, error } = await supabase.from("pages").select(cols)
      .eq("org_id", orgId).order("created_at").limit(200)
      .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
    if (!error && data) {
      return (data as unknown as Record<string, unknown>[])
        .filter((p) => !p.deleted_at) as unknown as EmbedPage[];
    }
    if (error && !/column|schema cache|PGRST204|draft_blocks|connected_form/i
      .test(error.message)) return [];
  }
  return [];
}
