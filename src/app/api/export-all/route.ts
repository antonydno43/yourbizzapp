import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";

export const dynamic = "force-dynamic";

const TABLES = [
  "leads", "contacts", "accounts", "deals", "tasks", "notes",
  "activities", "quotes", "invoices", "expenses", "products",
  "cases", "projects", "employees", "web_forms", "campaigns",
] as const;

/** Full workspace export (owner/admin). Your data is never locked in. */
export async function GET() {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  if (!["owner", "admin"].includes(org.role)) {
    return NextResponse.json(
      { error: "Only owners and admins can export the whole workspace." },
      { status: 403 }
    );
  }
  const supabase = await createClient();
  const bundle: Record<string, unknown> = {
    workspace: org.orgName,
    exported_at: new Date().toISOString(),
    exported_by_role: org.role,
  };
  for (const table of TABLES) {
    const { data } = await supabase
      .from(table).select("*").eq("org_id", org.orgId).limit(5000)
      .then((r) => r, () => ({ data: null }));
    bundle[table] = data ?? [];
  }
  return new NextResponse(JSON.stringify(bundle, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="yourbizz-workspace-export.json"`,
    },
  });
}
