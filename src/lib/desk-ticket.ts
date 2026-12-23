/**
 * Desk ticket create/status core — the ONE implementation behind
 * the Desk UI actions and the Urbis desk.* tools (Phase 6).
 * SLA targets come from the workspace policy with the same
 * defaults the Desk UI always used. Status changes WhatsApp the
 * linked contact only when they opted in and are not
 * do-not-contact.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isDoNotContact } from "@/lib/do-not-contact";
import { normalizePhone, sendWhatsApp } from "@/lib/whatsapp";
import { writeFailure } from "@/lib/write-check";

type Row = Record<string, unknown>;

export const TICKET_STATUSES = [
  "open", "in_progress", "waiting", "resolved", "closed",
] as const;

export async function createTicketCore(
  client: SupabaseClient,
  input: {
    orgId: string; userId: string; subject: string;
    description?: string | null; priority?: string;
    accountId?: string | null; contactId?: string | null;
    departmentId?: string | null; ticketType?: string;
    channel?: string; category?: string | null;
    customerEmail?: string | null;
  }
): Promise<Row> {
  const priority = ["low", "medium", "high", "urgent"].includes(
    String(input.priority)) ? String(input.priority) : "medium";
  const { data: policy } = await client.from("sla_policies")
    .select("first_response_hours, resolution_hours")
    .eq("org_id", input.orgId).eq("priority", priority).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const defaults: Record<string, { frt: number; res: number }> = {
    urgent: { frt: 1, res: 8 }, high: { frt: 2, res: 24 },
    medium: { frt: 4, res: 48 }, low: { frt: 8, res: 120 },
  };
  const frt = Number(policy?.first_response_hours ?? defaults[priority].frt);
  const res = Number(policy?.resolution_hours ?? defaults[priority].res);
  const base = {
    org_id: input.orgId, owner_id: input.userId,
    subject: input.subject.trim(),
    description: input.description?.trim() || null,
    priority,
    account_id: input.accountId || null,
    contact_id: input.contactId || null,
    sla_due_at: new Date(Date.now() + res * 3600000).toISOString(),
  };
  const extended = {
    ...base,
    department_id: input.departmentId || null,
    ticket_type: input.ticketType ?? "question",
    channel: input.channel ?? "manual",
    category: input.category?.trim() || null,
    customer_email: input.customerEmail?.trim() || null,
    first_response_due_at: new Date(Date.now() + frt * 3600000).toISOString(),
  };
  let { data, error } = await client.from("cases").insert(extended)
    .select("id, subject, priority, owner_id, status, contact_id").single()
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (error) {
    const retry = await client.from("cases").insert(base)
      .select("id, subject, priority, owner_id, status, contact_id").single();
    data = retry.data; error = retry.error;
  }
  if (error || !data) throw new Error(error?.message ?? "Could not create ticket.");
  return data as Row;
}

export interface TicketStatusResult {
  ticket: Row;
  previousStatus: string;
  whatsappNotified: boolean;
}

/**
 * Status change + consent-checked customer WhatsApp (resolved /
 * closed / in_progress only, opt-in required, do-not-contact
 * respected). Returns what actually happened so previews/results
 * never overclaim.
 */
export async function updateTicketStatusCore(
  client: SupabaseClient,
  input: { orgId: string; orgName: string; caseId: string; status: string }
): Promise<TicketStatusResult> {
  if (!(TICKET_STATUSES as readonly string[]).includes(input.status))
    throw new Error(`Unknown ticket status: ${input.status}`);
  const { data: ticket } = await client.from("cases")
    .select("id, subject, status, contact_id, first_response_at")
    .eq("id", input.caseId).eq("org_id", input.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!ticket) throw new Error("Ticket not found in this workspace.");
  const previousStatus = String(ticket.status);
  const patch = {
    status: input.status,
    ...(!ticket.first_response_at
      ? { first_response_at: new Date().toISOString() } : {}),
  };
  let result = await client.from("cases").update(patch)
    .eq("id", input.caseId).eq("org_id", input.orgId).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error && /first_response_at|column|schema cache|PGRST204|pre-migration/i.test(result.error.message)) {
    result = await client.from("cases").update({ status: input.status })
      .eq("id", input.caseId).eq("org_id", input.orgId).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
  }
  const failure = writeFailure(result, "Could not update the ticket status");
  if (failure) throw new Error(`${failure} The ticket status was NOT changed.`);
  let whatsappNotified = false;
  if (ticket.contact_id &&
      ["resolved", "closed", "in_progress"].includes(input.status) &&
      previousStatus !== input.status) {
    try {
      const { data: contact } = await client.from("contacts")
        .select("phone, whatsapp_opt_in, do_not_contact")
        .eq("id", ticket.contact_id).eq("org_id", input.orgId).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      const dnc = contact?.do_not_contact === true ||
        await isDoNotContact(client as never, input.orgId, {
          relatedId: String(ticket.contact_id),
          phone: contact?.phone ?? null,
        });
      if (contact?.phone && contact.whatsapp_opt_in === true && !dnc) {
        const to = normalizePhone(contact.phone);
        if (to.length >= 10) {
          const body = `Update from ${input.orgName}: your ticket "${ticket.subject}" is now ${input.status.replace("_", " ")}.`;
          const res = await sendWhatsApp({ to, body });
          await client.from("whatsapp_messages").insert({
            org_id: input.orgId, direction: "outbound", to_phone: to, body,
            status: res.ok ? "sent" : "queued",
            provider_message_id: res.providerId ?? null,
            related_type: "case", related_id: input.caseId,
          }).then(() => undefined, () => undefined);
          whatsappNotified = res.ok;
        }
      }
    } catch { /* status update already saved */ }
  }
  return {
    ticket: { ...(ticket as Row), status: input.status },
    previousStatus, whatsappNotified,
  };
}
