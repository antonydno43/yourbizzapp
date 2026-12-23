import { NextResponse } from "next/server";
import { guardApiRequest } from "@/lib/api-auth";

/** Public API v1 — invoices (read). Auth: Bearer API key from Settings. */
export async function GET(request: Request) {
  const { auth, response } = await guardApiRequest(request);
  if (!auth) return response;
  const { data, error } = await auth.svc
    .from("invoices")
    .select("id, number, customer_name, customer_email, status, total_paise, due_date, created_at")
    .eq("org_id", auth.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load invoices" }, { status: 500 });
  return NextResponse.json({ invoices: data ?? [] });
}
