import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";

/** Download one import job's error file (org-scoped, RLS + eq). */
export async function GET(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!id) return NextResponse.json({ error: "missing id" }, { status: 400 });
  const supabase = await createClient();
  const { data } = await supabase.from("import_jobs")
    .select("entity, error_csv").eq("id", id).eq("org_id", org.orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  const job = data as { entity: string; error_csv: string | null } | null;
  if (!job?.error_csv)
    return NextResponse.json({ error: "error file not found" }, { status: 404 });
  return new NextResponse(job.error_csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition":
        `attachment; filename="yourbizz-import-${job.entity}-errors.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
