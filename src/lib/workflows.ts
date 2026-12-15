import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail, emailShell, isEmailConfigured } from "@/lib/email";
import { escapeHtml } from "@/lib/security";
import { sendWhatsApp, normalizePhone } from "@/lib/whatsapp";
import { logAudit } from "@/lib/audit";

export type WorkflowEvent =
  | "lead.created"
  | "deal.created"
  | "deal.stage_changed"
  | "deal.won"
  | "deal.lost"
  | "case.created"
  | "task.overdue";

interface WorkflowRow {
  id: string;
  org_id: string;
  name: string;
  conditions: Record<string, unknown>;
  actions: { type: string; [k: string]: unknown }[];
}

/** Does a record satisfy a workflow's simple conditions? */
function matchesConditions(
  conditions: Record<string, unknown>,
  record: Record<string, unknown>
): boolean {
  if (!conditions || Object.keys(conditions).length === 0) return true;
  const field = conditions.field as string | undefined;
  if (!field) return true;
  const value = record[field];
  if (conditions.equals !== undefined) return value === conditions.equals;
  if (Array.isArray(conditions.in)) return (conditions.in as unknown[]).includes(value);
  return true;
}

/**
 * Fire all active workflows for an event. Runs are logged to workflow_runs.
 * Failures in one action never block the others or the triggering mutation.
 */
export async function fireWorkflows(
  svc: SupabaseClient,
  orgId: string,
  event: WorkflowEvent,
  record: Record<string, unknown>
): Promise<void> {
  const { data: workflows } = await svc
    .from("workflows")
    .select("id, org_id, name, conditions, actions")
    .eq("org_id", orgId)
    .eq("trigger_event", event)
    .eq("is_active", true);
  if (!workflows?.length) return;

  for (const wf of workflows as WorkflowRow[]) {
    if (!matchesConditions(wf.conditions, record)) {
      await svc.from("workflow_runs").insert({
        workflow_id: wf.id,
        record_id: (record.id as string) ?? null,
        status: "skipped",
        detail: { reason: "conditions not met" },
      });
      continue;
    }
    const results: string[] = [];
    for (const action of wf.actions) {
      try {
        results.push(await runAction(svc, orgId, action, record));
      } catch (e) {
        results.push(`failed: ${(e as Error).message}`);
      }
    }
    await svc.from("workflow_runs").insert({
      workflow_id: wf.id,
      record_id: (record.id as string) ?? null,
      status: results.some((r) => r.startsWith("failed")) ? "failed" : "done",
      detail: { results },
    });
  }
}

async function runAction(
  svc: SupabaseClient,
  orgId: string,
  action: { type: string; [k: string]: unknown },
  record: Record<string, unknown>
): Promise<string> {
  switch (action.type) {
    case "create_task": {
      const { error } = await svc.from("tasks").insert({
        org_id: orgId,
        owner_id: (record.owner_id as string) ?? null,
        title: String(action.title ?? "Follow up"),
        description: String(action.description ?? ""),
        due_at: action.due_days
          ? new Date(Date.now() + Number(action.due_days) * 86400000).toISOString()
          : null,
        priority: String(action.priority ?? "medium"),
        related_type: action.related_type as string | undefined,
        related_id: (record.id as string) ?? null,
      });
      if (error) throw new Error(error.message);
      return "task created";
    }
    case "send_email": {
      const to = (record.email as string) ?? "";
      if (!to) return "skipped: no email on record";
      if (!isEmailConfigured()) return "skipped: email not configured";
      const res = await sendEmail({
        to,
        subject: String(action.subject ?? "Update from YourBizz"),
        html: emailShell(
          String(action.subject ?? "Update"),
          escapeHtml(String(action.body ?? "Hello! Here's an update on your enquiry.")).replace(/\n/g, "<br/>")
        ),
      });
      await svc.from("email_logs").insert({
        org_id: orgId,
        to_email: to,
        subject: String(action.subject ?? ""),
        status: res.ok ? "sent" : "failed",
        provider_id: res.providerId ?? null,
        related_id: (record.id as string) ?? null,
      });
      return res.ok ? "email sent" : `email failed: ${res.error}`;
    }
    case "send_whatsapp": {
      const phone = (record.phone as string) ?? "";
      if (!phone) return "skipped: no phone on record";
      const res = await sendWhatsApp({
        to: normalizePhone(phone),
        body: String(action.body ?? "Hello! Thanks for reaching out."),
        templateName: (action.template as string) || undefined,
      });
      await svc.from("whatsapp_messages").insert({
        org_id: orgId,
        direction: "outbound",
        to_phone: normalizePhone(phone),
        body: String(action.body ?? ""),
        template_name: (action.template as string) || null,
        status: res.ok ? "sent" : "failed",
        provider_message_id: res.providerId ?? null,
        related_id: (record.id as string) ?? null,
      });
      return res.ok ? "whatsapp sent" : `whatsapp failed: ${res.error}`;
    }
    case "set_lead_status": {
      const { error } = await svc
        .from("leads")
        .update({ status: String(action.status) })
        .eq("id", record.id as string);
      if (error) throw new Error(error.message);
      return `lead status → ${action.status}`;
    }
    case "log_activity": {
      await svc.from("activities").insert({
        org_id: orgId,
        owner_id: (record.owner_id as string) ?? null,
        kind: "note",
        subject: String(action.subject ?? "Workflow note"),
        body: String(action.body ?? ""),
        related_id: (record.id as string) ?? null,
      });
      return "activity logged";
    }
    default:
      return `unknown action: ${action.type}`;
  }
}

/** Convenience: audit + workflow fire after a mutation. */
export async function afterMutation(
  svc: SupabaseClient,
  input: {
    orgId: string;
    actorId: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    detail?: Record<string, unknown>;
    event?: WorkflowEvent;
    record?: Record<string, unknown>;
  }
): Promise<void> {
  await logAudit(svc, {
    orgId: input.orgId,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    detail: input.detail,
  });
  if (input.event && input.record) {
    await fireWorkflows(svc, input.orgId, input.event, input.record);
  }
}
