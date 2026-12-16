import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { runWorkflowActions } from "@/lib/workflows";

/**
 * Webhook trigger: POST /api/hooks/workflow/<id>
 * Header: x-yourbizz-token: <token shown once when generated>
 * Body: JSON record (email, phone, name, ...) passed to the actions.
 * Zapier/Zoho-Flow style "catch hook".
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const token = request.headers.get("x-yourbizz-token") ?? "";
  if (!token) return NextResponse.json({ error: "token required" }, { status: 401 });
  let record: Record<string, unknown> = {};
  try {
    const body = await request.json();
    if (body && typeof body === "object") record = body as Record<string, unknown>;
  } catch { /* empty record */ }
  try {
    const svc = await createServiceClient();
    const { data: workflow } = await svc.from("workflows")
      .select("id, org_id, actions, is_active, webhook_token_hash")
      .eq("id", id).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!workflow || !workflow.is_active || !workflow.webhook_token_hash) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const given = createHash("sha256").update(token).digest();
    const expected = Buffer.from(workflow.webhook_token_hash, "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return NextResponse.json({ error: "invalid token" }, { status: 401 });
    }
    const results = await runWorkflowActions(
      svc, workflow.org_id,
      (Array.isArray(workflow.actions) ? workflow.actions : []) as { type: string }[],
      record);
    await svc.from("workflow_runs").insert({
      workflow_id: workflow.id,
      status: results.some((r) => r.startsWith("failed")) ? "failed" : "done",
      detail: { webhook: true, results },
    }).then(() => undefined, () => undefined);
    return NextResponse.json({ ok: true, results });
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}
