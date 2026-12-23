"use server";

/** Desk depth actions — departments, SLA policies, macros, views,
 *  ticket conversation thread. Additive; schema-gated. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText, escapeHtml, isValidEmail } from "@/lib/security";
import { sendEmail, emailShell, isEmailConfigured } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { emitSafe } from "@/lib/integration/emit";
import { writeFailure } from "@/lib/write-check";
import { ticketRefTag } from "@/lib/service-work";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

const MIGRATION_HINT =
  "Run migration 20261216190000_desk_depth.sql in Supabase first, then retry.";
const SETTINGS = "/dashboard/cases/settings";

/* ---------------- Departments ---------------- */

export async function createDepartment(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 80);
  if (!name) redirect(`${SETTINGS}?error=` + encodeURIComponent("Department needs a name."));
  const supabase = await createClient();
  const { error } = await supabase.from("departments").insert({
    org_id: org.orgId, name,
    description: cleanText(formData.get("description"), 200) || null,
    color: cleanText(formData.get("color"), 20) || "indigo",
    support_email: cleanText(formData.get("support_email"), 120) || null,
  });
  if (error) redirect(`${SETTINGS}?error=` + encodeURIComponent(
    error.message.includes("duplicate") ? "Department already exists." : MIGRATION_HINT));
  revalidatePath("/dashboard/cases");
  redirect(`${SETTINGS}?done=` + encodeURIComponent(`Department “${name}” created.`));
}

export async function deleteDepartment(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const result = await supabase.from("departments").delete()
    .eq("id", cleanText(formData.get("department_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  const failure = writeFailure(result, "Could not delete the department");
  if (failure)
    redirect(`${SETTINGS}?error=` + encodeURIComponent(`${failure} The department was NOT deleted.`));
  revalidatePath("/dashboard/cases");
  redirect(`${SETTINGS}?done=` + encodeURIComponent("Department deleted (tickets kept)."));
}

/* ---------------- SLA policies ---------------- */

export async function updateSlaPolicies(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const businessHoursOnly = formData.get("business_hours_only") === "on";
  const workStart = Math.min(23, Math.max(0, Number(formData.get("work_start_hour")) || 9));
  const workEnd = Math.min(24, Math.max(workStart + 1, Number(formData.get("work_end_hour")) || 18));
  const workDays = formData.getAll("work_day")
    .map((d) => Number(d)).filter((d) => d >= 0 && d <= 6);
  for (const priority of ["urgent", "high", "medium", "low"]) {
    const frt = Number(formData.get(`frt_${priority}`));
    const res = Number(formData.get(`res_${priority}`));
    if (!Number.isFinite(frt) || frt <= 0 || !Number.isFinite(res) || res <= 0) continue;
    const basePolicy = {
      org_id: org.orgId, priority,
      first_response_hours: Math.min(frt, 8760),
      resolution_hours: Math.min(res, 8760),
    };
    let result = await supabase.from("sla_policies").upsert({
      ...basePolicy,
      business_hours_only: businessHoursOnly,
      work_start_hour: workStart, work_end_hour: workEnd,
      work_days: (workDays.length ? workDays : [1, 2, 3, 4, 5, 6]).join(","),
    }, { onConflict: "org_id,priority" }).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
    if (result.error && /business_hours|work_|column|schema cache|pre-migration/i.test(result.error.message)) {
      // Pre-20261223243000: hours still save; business-hours waits.
      result = await supabase.from("sla_policies")
        .upsert(basePolicy, { onConflict: "org_id,priority" }).select("id");
      if (!writeFailure(result, "sla") && businessHoursOnly)
        redirect(`${SETTINGS}?done=` + encodeURIComponent(
          "SLA hours saved. Business-hours clocks need migration 20261223243000_phase3_service_work.sql — run it, then save again."));
    }
    if (writeFailure(result, "sla"))
      redirect(`${SETTINGS}?error=` + encodeURIComponent(
        result.error ? MIGRATION_HINT
          : `SLA policy for ${priority} was NOT saved — nothing was changed for it.`));
  }
  revalidatePath("/dashboard/cases");
  redirect(`${SETTINGS}?done=` + encodeURIComponent(
    "SLA policies saved — new tickets get these targets automatically."));
}

/* ---------------- Macros ---------------- */

export async function createMacro(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 100);
  if (!name) redirect(`${SETTINGS}?error=` + encodeURIComponent("Macro needs a name."));
  const supabase = await createClient();
  const { error } = await supabase.from("macros").insert({
    org_id: org.orgId, name,
    body: cleanText(formData.get("body"), 5000),
    set_status: cleanText(formData.get("set_status"), 20) || null,
    set_priority: cleanText(formData.get("set_priority"), 20) || null,
    add_tags: cleanText(formData.get("add_tags"), 200) || null,
    assign_to_me: formData.get("assign_to_me") === "on",
  });
  if (error) redirect(`${SETTINGS}?error=` + encodeURIComponent(
    error.message.includes("duplicate") ? "Macro already exists." : MIGRATION_HINT));
  redirect(`${SETTINGS}?done=` + encodeURIComponent(`Macro “${name}” saved.`));
}

export async function deleteMacro(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const result = await supabase.from("macros").delete()
    .eq("id", cleanText(formData.get("macro_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  const failure = writeFailure(result, "Could not delete the macro");
  if (failure)
    redirect(`${SETTINGS}?error=` + encodeURIComponent(`${failure} The macro was NOT deleted.`));
  redirect(`${SETTINGS}?done=` + encodeURIComponent("Macro deleted."));
}

/** One click: post the reply AND apply status/priority/tags/assignee. */
export async function applyMacro(caseId: string, formData: FormData) {
  const org = await ctx();
  const macroId = cleanText(formData.get("macro_id"), 60);
  const supabase = await createClient();
  const [{ data: macro }, { data: ticket }] = await Promise.all([
    supabase.from("macros").select("*").eq("id", macroId).eq("org_id", org.orgId).maybeSingle(),
    supabase.from("cases").select("id, tags, first_response_at, customer_email, subject")
      .eq("id", caseId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
  ]);
  if (!macro || !ticket) {
    redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
      "Macro or ticket not found — nothing was applied."));
  }
  const now = new Date().toISOString();
  if (macro.body) {
    const { error: msgError } = await supabase.from("case_messages").insert({
      org_id: org.orgId, case_id: caseId, author_id: org.userId,
      kind: "public", channel: "web", body: macro.body,
    });
    if (msgError) redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
      `Macro reply not posted: ${msgError.message}`));
  }
  const update: Record<string, unknown> = {};
  if (macro.set_status) {
    update.status = macro.set_status;
    if (["resolved", "closed"].includes(macro.set_status)) update.resolved_at = now;
  }
  if (macro.set_priority) update.priority = macro.set_priority;
  if (macro.assign_to_me) update.owner_id = org.userId;
  if (macro.add_tags) {
    const existing = String(ticket.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
    update.tags = [...new Set([...existing,
      ...macro.add_tags.split(",").map((t: string) => t.trim()).filter(Boolean)])].join(", ");
  }
  if (!ticket.first_response_at) update.first_response_at = now;
  const result = Object.keys(update).length
    ? await supabase.from("cases")
        .update(update).eq("id", caseId).eq("org_id", org.orgId).select("id")
    : { error: null, data: [{ id: caseId }] };
  const failure = writeFailure(result, "Macro changes not saved");
  if (failure) redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
    `${failure} The reply above may already be posted; the ticket fields were NOT changed.`));
  await emailCustomer(org.orgId, ticket.customer_email, ticket.subject, macro.body, caseId);
  revalidatePath(`/dashboard/cases/${caseId}`);
  revalidatePath("/dashboard/cases");
  redirect(`/dashboard/cases/${caseId}?done=` +
    encodeURIComponent(`Macro “${macro.name}” applied.`));
}

/* ---------------- Saved views ---------------- */

export async function createCaseView(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 80);
  if (!name) redirect(`${SETTINGS}?error=` + encodeURIComponent("View needs a name."));
  const filter: Record<string, string | boolean> = {};
  for (const key of ["status", "priority", "department_id", "assignee"]) {
    const value = cleanText(formData.get(key), 60);
    if (value) filter[key] = value;
  }
  if (formData.get("breaching") === "on") filter.breaching = true;
  const supabase = await createClient();
  const { error } = await supabase.from("case_views").insert({
    org_id: org.orgId, owner_id: org.userId, name, filter,
    is_shared: formData.get("is_shared") !== "off",
  });
  if (error) redirect(`${SETTINGS}?error=` + encodeURIComponent(
    error.message.includes("duplicate") ? "View already exists." : MIGRATION_HINT));
  redirect(`${SETTINGS}?done=` + encodeURIComponent(`View “${name}” saved.`));
}

export async function deleteCaseView(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const result = await supabase.from("case_views").delete()
    .eq("id", cleanText(formData.get("view_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  const failure = writeFailure(result, "Could not delete the view");
  if (failure)
    redirect(`${SETTINGS}?error=` + encodeURIComponent(`${failure} The view was NOT deleted.`));
  redirect(`${SETTINGS}?done=` + encodeURIComponent("View deleted."));
}

/* ---------------- Ticket thread ---------------- */

async function emailCustomer(
  orgId: string, to: string | null | undefined,
  subject: string, body: string, caseId?: string,
) {
  if (!body || !to || !isValidEmail(to) || !isEmailConfigured()) return;
  try {
    const supabase = await createClient();
    const sender = await loadSenderIdentity(supabase, orgId);
    await sendEmail({
      to,
      subject: `Re: ${subject}${caseId ? ` ${ticketRefTag(caseId)}` : ""}`,
      html: emailShell(`Update from ${sender.businessName}`,
        `<p>${escapeHtml(body).replace(/\n/g, "<br/>")}</p>`, sender),
      sender,
    });
  } catch { /* reply is saved on the ticket regardless */ }
}

export async function replyToCase(caseId: string, formData: FormData) {
  const org = await ctx();
  const body = cleanText(formData.get("body"), 10000);
  const kind = formData.get("kind") === "internal" ? "internal" : "public";
  const newStatus = cleanText(formData.get("new_status"), 20);
  if (!body) redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent("Reply is empty."));
  const supabase = await createClient();
  const { data: ticket } = await supabase.from("cases")
    .select("subject, customer_email, first_response_at, status")
    .eq("id", caseId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!ticket) redirect("/dashboard/cases");
  const { error } = await supabase.from("case_messages").insert({
    org_id: org.orgId, case_id: caseId, author_id: org.userId,
    kind, channel: "web", body,
  });
  if (error) {
    redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(MIGRATION_HINT));
  }
  const now = new Date().toISOString();
  const update: Record<string, unknown> = {};
  if (kind === "public" && !ticket.first_response_at) update.first_response_at = now;
  if (newStatus && ["open", "in_progress", "waiting", "resolved", "closed"].includes(newStatus)) {
    update.status = newStatus;
    if (["resolved", "closed"].includes(newStatus)) update.resolved_at = now;
  } else if (kind === "public" && ticket.status === "open") {
    update.status = "in_progress";
  }
  let statusNote = "";
  if (Object.keys(update).length > 0) {
    const result = await supabase.from("cases").update(update)
      .eq("id", caseId).eq("org_id", org.orgId).select("id");
    if (writeFailure(result, "status"))
      statusNote = " The ticket status could not be updated — change it above.";
  }
  if (kind === "public") {
    await emailCustomer(org.orgId, ticket.customer_email, ticket.subject, body, caseId);
  }
  revalidatePath(`/dashboard/cases/${caseId}`);
  revalidatePath("/dashboard/cases");
  redirect(`/dashboard/cases/${caseId}?done=` + encodeURIComponent(
    (kind === "internal" ? "Internal note added." : "Reply posted.") + statusNote));
}

export async function updateCaseFields(caseId: string, formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: before } = await supabase.from("cases")
    .select("status, owner_id, contact_id")
    .eq("id", caseId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!before)
    redirect("/dashboard/cases?error=" + encodeURIComponent(
      "Ticket not found in this workspace — nothing was changed."));
  const status = cleanText(formData.get("status"), 20) || "open";
  const priority = cleanText(formData.get("priority"), 20) || "medium";
  const ticketType = cleanText(formData.get("ticket_type"), 30) || "question";
  if (!["open", "in_progress", "waiting", "resolved", "closed"].includes(status) ||
      !["low", "medium", "high", "urgent"].includes(priority))
    redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
      "Unknown ticket status or priority — nothing was changed."));
  const departmentId = cleanText(formData.get("department_id"), 60) || null;
  const ownerId = cleanText(formData.get("owner_id"), 60) || null;
  if (departmentId) {
    const { data: dept } = await supabase.from("departments").select("id")
      .eq("id", departmentId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!dept)
      redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
        "That department is not in this workspace — nothing was changed."));
  }
  if (ownerId) {
    const { data: member } = await supabase.from("organization_members")
      .select("profile_id").eq("org_id", org.orgId).eq("profile_id", ownerId)
      .maybeSingle();
    if (!member)
      redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
        "That assignee is not a member of this workspace — nothing was changed."));
  }
  const update: Record<string, unknown> = {
    status, priority, ticket_type: ticketType,
    department_id: departmentId, owner_id: ownerId,
    category: cleanText(formData.get("category"), 80) || null,
  };
  if (["resolved", "closed"].includes(String(update.status))) {
    update.resolved_at = new Date().toISOString();
  }
  let result = await supabase.from("cases").update(update)
    .eq("id", caseId).eq("org_id", org.orgId).select("id");
  if (result.error && /ticket_type|department_id|category|column|schema cache|PGRST204/i.test(result.error.message)) {
    // Pre-migration fallback: status + priority only.
    result = await supabase.from("cases")
      .update({ status: update.status, priority: update.priority })
      .eq("id", caseId).eq("org_id", org.orgId).select("id");
  }
  const failure = writeFailure(result, "Could not update the ticket");
  if (failure)
    redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
      `${failure} The ticket was NOT updated.`));
  // Domain events via outbox (Phase 6) on actual changes only.
  if (before && update.owner_id && update.owner_id !== before.owner_id) {
    await emitSafe(supabase, {
      orgId: org.orgId, eventType: "case.assigned",
      aggregateType: "case", aggregateId: caseId, actorId: org.userId,
      payload: { assignee_id: update.owner_id, contact_id: before.contact_id ?? null },
    });
  }
  if (before && update.status !== before.status) {
    await emitSafe(supabase, {
      orgId: org.orgId, eventType: "case.status_changed",
      aggregateType: "case", aggregateId: caseId, actorId: org.userId,
      payload: {
        status: update.status, previous_status: before.status,
        contact_id: before.contact_id ?? null,
      },
    });
  }
  revalidatePath(`/dashboard/cases/${caseId}`);
  revalidatePath("/dashboard/cases");
  redirect(`/dashboard/cases/${caseId}?done=` + encodeURIComponent("Ticket updated."));
}

export async function addCaseTime(caseId: string, formData: FormData) {
  const org = await ctx();
  const minutes = Math.max(1, Math.min(100000, Number(formData.get("minutes")) || 0));
  const supabase = await createClient();
  const { data: ticket } = await supabase.from("cases")
    .select("time_spent_minutes").eq("id", caseId).eq("org_id", org.orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (!ticket)
    redirect("/dashboard/cases?error=" + encodeURIComponent(
      "Ticket not found in this workspace — no time was logged."));
  const result = await supabase.from("cases")
    .update({ time_spent_minutes: (ticket.time_spent_minutes ?? 0) + minutes })
    .eq("id", caseId).eq("org_id", org.orgId)
    .eq("time_spent_minutes", ticket.time_spent_minutes ?? 0).select("id");
  const failure = writeFailure(result, "Could not log time");
  if (failure)
    redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(
      `${failure} No time was logged — refresh and retry.`));
  revalidatePath(`/dashboard/cases/${caseId}`);
  redirect(`/dashboard/cases/${caseId}?done=` + encodeURIComponent(`${minutes} minutes logged.`));
}

export async function createChildTicket(caseId: string, formData: FormData) {
  const org = await ctx();
  const subject = cleanText(formData.get("subject"), 200);
  if (!subject) redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent("Child ticket needs a subject."));
  const supabase = await createClient();
  const { data: parent } = await supabase.from("cases")
    .select("account_id, contact_id, department_id, priority, customer_email")
    .eq("id", caseId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const { data: child, error } = await supabase.from("cases").insert({
    org_id: org.orgId, owner_id: org.userId, subject,
    description: cleanText(formData.get("description"), 2000) || null,
    parent_id: caseId,
    account_id: parent?.account_id ?? null,
    contact_id: parent?.contact_id ?? null,
    department_id: parent?.department_id ?? null,
    priority: parent?.priority ?? "medium",
    customer_email: parent?.customer_email ?? null,
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (error || !child) {
    redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(MIGRATION_HINT));
  }
  revalidatePath(`/dashboard/cases/${caseId}`);
  redirect(`/dashboard/cases/${child.id}?done=` + encodeURIComponent("Child ticket created."));
}
