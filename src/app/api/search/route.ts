import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { paletteLabel, searchWorkspace } from "@/lib/search-service";

/**
 * Command-palette / global search. Thin surface over the shared
 * search service (src/lib/search-service.ts) — the same entities,
 * labels and custom-role permission filtering as the search page
 * and the Urbis search tools (Phase 8 dedupe; this route used to
 * carry its own copy of every query).
 */
export async function GET(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ results: [] }, { status: 401 });
  const q = cleanText(new URL(request.url).searchParams.get("q"), 80);
  const supabase = await createClient();
  const found = await searchWorkspace(supabase, org, q, {
    perEntityLimit: 5,
    customLimit: 10,
  });
  const results = found.slice(0, 30).map((r) => ({
    label: paletteLabel(r),
    kind: r.kind,
    href: r.href,
  }));
  return NextResponse.json({ results });
}
