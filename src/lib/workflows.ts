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
  | "task.overdue"
  | "custom_record.created"
  | "custom_record.updated"
  | "pos.order_settled"
  | "inventory.low_stock"
  | "invoice.payment_recorded"
  | "invoice.paid"
  | "case.assigned"
  | "case.status_changed"
  | "campaign.sent";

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
    for (let i = 0; i < wf.actions.length; i++) {
      const action = wf.actions[i];
      if (action.type === "delay") {
        const hours = Math.min(24 * 30, Math.max(0.01, Number(action.hours) || 1));
        const remaining = wf.actions.slice(i + 1);
        if (remaining.length > 0) {
          await svc.from("workflow_delayed_runs").insert({
            org_id: orgId, workflow_id: wf.id, actions: remaining,
            record, run_at: new Date(Date.now() + hours * 3600000).toISOString(),
          }).then(() => undefined, () => undefined);
          results.push(`delayed ${remaining.length} step(s) by ${hours}h`);
        }
        break;
      }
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
    case "notify_team": {
      const { data: members } = await svc.from("organization_members")
        .select("profile_id").eq("org_id", orgId).limit(100);
      if (!members?.length) return "skipped: no members";
      await svc.from("notifications").insert(members.map((m) => ({
        org_id: orgId, profile_id: m.profile_id,
        title: String(action.title ?? "Workflow alert"),
        body: String(action.body ?? ""),
        link: String(action.link ?? "/dashboard"),
      })));
      return `notified ${members.length} teammate(s)`;
    }
    case "create_case": {
      const { error } = await svc.from("cases").insert({
        org_id: orgId,
        subject: String(action.subject ?? "Follow-up needed"),
        description: String(action.description ?? ""),
        priority: String(action.priority ?? "medium"),
        customer_email: (record.email as string) ?? null,
      }).then((r) => r, () => ({ error: { message: "pre-migration" } }));
      if (error) {
        const retry = await svc.from("cases").insert({
          org_id: orgId,
          subject: String(action.subject ?? "Follow-up needed"),
          description: String(action.description ?? ""),
          priority: String(action.priority ?? "medium"),
        });
        if (retry.error) throw new Error(retry.error.message);
      }
      return "ticket created";
    }
    case "webhook_post": {
      const url = String(action.url ?? "");
      if (!/^https:\/\//.test(url)) return "skipped: webhook URL must be https";
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "yourbizz.workflow", record }),
        signal: AbortSignal.timeout(10000),
      });
      return res.ok ? `webhook posted (${res.status})` : `webhook failed: ${res.status}`;
    }
    case "update_deal_stage": {
      if (!record.id) return "skipped: no record";
      const { error } = await svc.from("deals")
        .update({ stage: String(action.stage ?? "") })
        .eq("id", record.id as string).eq("org_id", orgId);
      if (error) throw new Error(error.message);
      return `deal stage → ${action.stage}`;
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

/** Run a stored action list (delayed runs, webhook triggers, test runs). */
export async function runWorkflowActions(
  svc: SupabaseClient, orgId: string,
  actions: { type: string; [k: string]: unknown }[],
  record: Record<string, unknown>,
): Promise<string[]> {
  const results: string[] = [];
  for (const action of actions) {
    if (action.type === "delay") { results.push("delay skipped in direct run"); continue; }
    try {
      results.push(await runAction(svc, orgId, action, record));
    } catch (e) {
      results.push(`failed: ${(e as Error).message}`);
    }
  }
  return results;
}
