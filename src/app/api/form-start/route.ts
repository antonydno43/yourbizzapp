import { createServiceClient } from "@/lib/supabase/server";
import { cleanText } from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Form "start" instrumentation (Phase 3 analytics): the public form
 * beacons once on first interaction. Views were already counted on
 * page load; completions are stored submissions. Always 204 — this
 * endpoint must not become an oracle for which slugs exist, and
 * counting is best-effort (read-modify-write, like view_count).
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { slug?: unknown };
    const slug = cleanText(body.slug, 120);
    if (slug && (await rateLimitRequest(`form-start:${slug}`, 30, 10 * 60 * 1000))) {
      const svc = await createServiceClient();
      const { data: form } = await svc.from("web_forms")
        .select("id, is_active, status, start_count")
        .eq("slug", slug).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      const row = form as { id: string; is_active: boolean; status?: string; start_count?: number } | null;
      if (row?.is_active && (!row.status || row.status === "published")) {
        await svc.from("web_forms")
          .update({ start_count: (row.start_count ?? 0) + 1 })
          .eq("id", row.id)
          .then(() => undefined, () => undefined);
      }
    }
  } catch {
    /* instrumentation is best-effort */
  }
  return new Response(null, { status: 204 });
}
