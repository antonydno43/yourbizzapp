"use server";

/**
 * Cross-app tool actions (Phase 4): the server boundary for the
 * allowlisted tool registry. Workspace/user come from the session;
 * the client only names a tool + arguments, previews the exact
 * proposal, then confirms that proposal id. Nothing executes from
 * raw client arguments.
 */
import { revalidatePath } from "next/cache";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { executeTool, planTool } from "@/lib/integration/tool-service";
import { rateLimitActor } from "@/lib/rate-limit";
import { RATE_BUDGETS, RATE_LIMIT_MESSAGE } from "@/lib/hardening";
import { checkUrbisQuota } from "@/lib/urbis-quota";


export interface ToolActionResult {
  ok: boolean;
  error?: string;
  kind?: "read" | "proposal";
  summary?: string[];
  affected?: { label: string; href: string }[];
  runId?: string;
  result?: unknown;
  links?: { label: string; href: string }[];
  message?: string;
}

export async function planToolAction(
  toolName: string,
  args: Record<string, unknown>,
  idempotencyKey?: string
): Promise<ToolActionResult> {
  const org = await getOrgContext();
  if (!org) return { ok: false, error: "Sign in and pick a workspace first." };
  if (!rateLimitActor("tool-plan", org.orgId, org.userId, RATE_BUDGETS.toolPlan))
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  try {
    const supabase = await createClient();
    const plan = await planTool(org, supabase, toolName, args, idempotencyKey);
    return plan.kind === "read"
      ? {
          ok: true, kind: "read", summary: plan.preview.summary,
          affected: plan.preview.affected, result: plan.result,
        }
      : {
          ok: true, kind: "proposal", summary: plan.preview.summary,
          affected: plan.preview.affected, runId: plan.runId,
        };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not prepare that." };
  }
}

export async function executeToolAction(runId: string): Promise<ToolActionResult> {
  const org = await getOrgContext();
  if (!org) return { ok: false, error: "Sign in and pick a workspace first." };
  if (!rateLimitActor("tool-execute", org.orgId, org.userId, RATE_BUDGETS.toolExecute))
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  try {
    const supabase = await createClient();
    const quota = await checkUrbisQuota(supabase, org);
    if (!quota.allowed) return { ok: false, error: quota.message };
    const svc = await createServiceClient().catch(() => null);
    const result = await executeTool(org, supabase, svc, runId);
    revalidatePath("/dashboard/leads");
    revalidatePath("/dashboard/deals");
    revalidatePath("/dashboard/quotes");
    revalidatePath("/dashboard/books");
    revalidatePath("/dashboard/tasks");
    return { ok: true, message: result.summary, links: result.links };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Execution failed." };
  }
}
