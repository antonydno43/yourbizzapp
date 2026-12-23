"use server";

/**
 * Phase 3-B service/work actions (docs/audit/service-work.md):
 * Desk bulk actions, Projects CRM link / members / comments / task
 * assignees, People self-service + org fields, Approvals
 * change-request decision + approver assignment, Wiki version
 * restore. Existing canonical actions stay canonical — these only
 * add the missing doors. Schema-gated features say so plainly
 * pre-migration (20261223243000) instead of fake-succeeding.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { writeFailure } from "@/lib/write-check";
import { emitSafe } from "@/lib/integration/emit";
import { closeApprovalMirror, mirrorApproval } from "@/lib/approvals-core";
import { dateRangesOverlap, leaveWorkingDays } from "@/lib/service-work";
import { istToday } from "@/lib/utils";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}
function back(path: string, kind: "done" | "error", message: string): never {
  redirect(`${path}?${kind}=${encodeURIComponent(message)}`);
}
const MIGRATION =
  "Run migration 20261223243000_phase3_service_work.sql in Supabase first, then retry. Nothing was changed.";

/* ---------------- Desk: bulk actions ---------------- */

/**
 * Bulk status / priority / assignee / tag over checked tickets.
 * One org-scoped update per action kind; reports the real count
 * changed (zero-row = error, never fake success).
 */
export async function bulkUpdateTickets(formData: FormData) {
  const org = await ctx();
  if (org.role === "viewer")
    back("/dashboard/cases", "error", "Viewers cannot change tickets. Nothing was changed.");
  const ids = formData.getAll("case_id").map((v) => cleanText(v, 60)).filter(Boolean);
  if (!ids.length)
    back("/dashboard/cases", "error", "Tick at least one ticket first. Nothing was changed.");
  if (ids.length > 100)
    back("/dashboard/cases", "error", "Bulk actions cover at most 100 tickets at a time. Nothing was changed.");
  const action = cleanText(formData.get("bulk_action"), 20);
  const supabase = await createClient();
  const patch: Record<string, unknown> = {};
  let label = "";
  if (action === "status") {
    const status = cleanText(formData.get("status"), 20);
    if (!["open", "in_progress", "waiting", "resolved", "closed"].includes(status))
      back("/dashboard/cases", "error", "Pick a valid status. Nothing was changed.");
    patch.status = status;
    if (["resolved", "closed"].includes(status))
      patch.resolved_at = new Date().toISOString();
    label = `marked ${status.replace("_", " ")}`;
  } else if (action === "priority") {
    const priority = cleanText(formData.get("priority"), 20);
    if (!["low", "medium", "high", "urgent"].includes(priority))
      back("/dashboard/cases", "error", "Pick a valid priority. Nothing was changed.");
    patch.priority = priority;
    label = `set to ${priority} priority`;
  } else if (action === "assign") {
    const assignee = cleanText(formData.get("assignee_id"), 60);
    if (assignee) {
      const { data: member } = await supabase.from("organization_members")
        .select("profile_id").eq("org_id", org.orgId)
        .eq("profile_id", assignee).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (!member)
        back("/dashboard/cases", "error", "That assignee is not in this workspace. Nothing was changed.");
    }
    patch.owner_id = assignee || null;
    label = assignee ? "assigned" : "unassigned";
  } else if (action === "tag") {
    const tag = cleanText(formData.get("tag"), 40).toLowerCase();
    if (!tag) back("/dashboard/cases", "error", "Type a tag first. Nothing was changed.");
    // Tags are a comma list per ticket — merge, never overwrite.
    const { data: rows } = await supabase.from("cases")
      .select("id, tags").eq("org_id", org.orgId).in("id", ids);
    let changed = 0;
    for (const row of rows ?? []) {
      const tags = String(row.tags ?? "").split(",")
        .map((t) => t.trim().toLowerCase()).filter(Boolean);
      if (tags.includes(tag)) continue;
      const r = await supabase.from("cases")
        .update({ tags: [...tags, tag].join(", ") })
        .eq("id", row.id).eq("org_id", org.orgId).select("id");
      if (!writeFailure(r, "tag")) changed++;
    }
    revalidatePath("/dashboard/cases");
    back("/dashboard/cases", changed ? "done" : "error",
      changed ? `Tag “${tag}” added to ${changed} ticket(s).`
        : `No ticket changed — they may already carry “${tag}”.`);
  } else {
    back("/dashboard/cases", "error", "Pick a bulk action first. Nothing was changed.");
  }
  let result = await supabase.from("cases").update(patch)
    .eq("org_id", org.orgId).in("id", ids).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
  if (result.error && /resolved_at|column|schema cache/i.test(result.error.message)) {
    const { resolved_at: _r, ...rest } = patch;
    result = await supabase.from("cases").update(rest)
      .eq("org_id", org.orgId).in("id", ids).select("id");
  }
  const failure = writeFailure(result, "Bulk update failed");
  if (failure)
    back("/dashboard/cases", "error", `${failure} No tickets were changed.`);
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "case.status_changed",
    aggregateType: "case", aggregateId: ids[0], actorId: org.userId,
    payload: { bulk: true, count: result.data?.length ?? 0, action },
  });
  revalidatePath("/dashboard/cases");
  back("/dashboard/cases", "done",
    `${result.data?.length ?? 0} ticket(s) ${label}.`);
}

/* ---------------- Projects: CRM link, members, comments, assignees -- */

export async function linkProjectCrm(projectId: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/projects/${projectId}`;
  if (org.role === "viewer")
    back(path, "error", "Viewers cannot change projects. Nothing was changed.");
  const accountId = cleanText(formData.get("account_id"), 60) || null;
  const dealId = cleanText(formData.get("deal_id"), 60) || null;
  const supabase = await createClient();
  // Validate both FKs belong to this workspace before linking.
  if (accountId) {
    const { data } = await supabase.from("accounts").select("id, name")
      .eq("id", accountId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!data) back(path, "error", "That account is not in this workspace. Nothing was changed.");
  }
  let dealAccountId: string | null = null;
  if (dealId) {
    const { data } = await supabase.from("deals")
      .select("id, account_id, title")
      .eq("id", dealId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!data) back(path, "error", "That deal is not in this workspace. Nothing was changed.");
    dealAccountId = (data as { account_id?: string | null }).account_id ?? null;
  }
  const patch = {
    account_id: accountId ?? dealAccountId,
    deal_id: dealId,
  };
  let result = await supabase.from("projects").update(patch)
    .eq("id", projectId).eq("org_id", org.orgId).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error && /deal_id|column|schema cache|pre-migration/i.test(result.error.message)) {
    // Pre-migration: account link still saves; say the deal part waits.
    const retry = await supabase.from("projects")
      .update({ account_id: patch.account_id })
      .eq("id", projectId).eq("org_id", org.orgId).select("id");
    const failure = writeFailure(retry, "Could not link the project");
    if (failure) back(path, "error", `${failure} The project was NOT changed.`);
    revalidatePath(path); revalidatePath("/dashboard/projects");
    back(path, "done",
      "Account linked. Deal link needs migration 20261223243000_phase3_service_work.sql — run it, then link the deal.");
  }
  const failure = writeFailure(result, "Could not link the project");
  if (failure) back(path, "error", `${failure} The project was NOT changed.`);
  revalidatePath(path); revalidatePath("/dashboard/projects");
  back(path, "done", dealId || accountId
    ? "Project linked to CRM — won work and delivery now share one record."
    : "CRM link removed from this project.");
}

export async function addProjectMember(projectId: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/projects/${projectId}`;
  if (org.role === "viewer")
    back(path, "error", "Viewers cannot change project members. Nothing was changed.");
  const profileId = cleanText(formData.get("profile_id"), 60);
  const role = cleanText(formData.get("role"), 10) === "lead" ? "lead" : "member";
  const supabase = await createClient();
  const [{ data: project }, { data: member }] = await Promise.all([
    supabase.from("projects").select("id").eq("id", projectId)
      .eq("org_id", org.orgId).maybeSingle().then((r) => r, () => ({ data: null })),
    supabase.from("organization_members").select("profile_id")
      .eq("org_id", org.orgId).eq("profile_id", profileId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
  ]);
  if (!project) back("/dashboard/projects", "error", "Project not found in this workspace.");
  if (!member) back(path, "error", "That person is not a workspace member. Nothing was changed.");
  const result = await supabase.from("project_members").upsert(
    { org_id: org.orgId, project_id: projectId, profile_id: profileId, role },
    { onConflict: "project_id,profile_id" },
  ).select("id").then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error) back(path, "error", MIGRATION);
  revalidatePath(path);
  back(path, "done", `Project ${role} added.`);
}

export async function removeProjectMember(projectId: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/projects/${projectId}`;
  if (org.role === "viewer")
    back(path, "error", "Viewers cannot change project members. Nothing was changed.");
  const supabase = await createClient();
  const result = await supabase.from("project_members").delete()
    .eq("org_id", org.orgId).eq("project_id", projectId)
    .eq("profile_id", cleanText(formData.get("profile_id"), 60))
    .select("id").then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error) back(path, "error", MIGRATION);
  const failure = writeFailure(result, "Could not remove the member");
  if (failure) back(path, "error", `${failure} They are still on the project.`);
  revalidatePath(path);
  back(path, "done", "Member removed from this project (their tasks stay).");
}

export async function addProjectComment(projectId: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/projects/${projectId}`;
  if (org.role === "viewer")
    back(path, "error", "Viewers cannot comment. Nothing was posted.");
  const body = cleanText(formData.get("body"), 5000);
  if (!body) back(path, "error", "Comment is empty. Nothing was posted.");
  const supabase = await createClient();
  const [{ data: project }, { data: me }] = await Promise.all([
    supabase.from("projects").select("id, name").eq("id", projectId)
      .eq("org_id", org.orgId).maybeSingle().then((r) => r, () => ({ data: null })),
    supabase.from("profiles").select("full_name, email")
      .eq("id", org.userId).maybeSingle().then((r) => r, () => ({ data: null })),
  ]);
  if (!project) back("/dashboard/projects", "error", "Project not found in this workspace.");
  const result = await supabase.from("project_comments").insert({
    org_id: org.orgId, project_id: projectId, author_id: org.userId,
    author_name: (me as { full_name?: string } | null)?.full_name
      ?? (me as { email?: string } | null)?.email ?? null,
    body,
  }).select("id").then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error) back(path, "error", MIGRATION);
  // Notify project members (except the author) in-app.
  const { data: members } = await supabase.from("project_members")
    .select("profile_id").eq("org_id", org.orgId).eq("project_id", projectId)
    .then((r) => r, () => ({ data: null }));
  const targets = (members ?? [])
    .map((m) => m.profile_id).filter((id) => id !== org.userId);
  if (targets.length) {
    await supabase.from("notifications").insert(targets.map((profileId) => ({
      org_id: org.orgId, profile_id: profileId,
      title: `New comment on ${project.name}`,
      body: body.slice(0, 200), link: path,
    }))).then(() => undefined, () => undefined);
  }
  revalidatePath(path);
  back(path, "done", "Comment posted.");
}

/** Assign a project task to a workspace member (tasks.owner_id). */
export async function assignProjectTask(projectId: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/projects/${projectId}`;
  if (org.role === "viewer")
    back(path, "error", "Viewers cannot assign tasks. Nothing was changed.");
  const taskId = cleanText(formData.get("task_id"), 60);
  const assignee = cleanText(formData.get("assignee_id"), 60);
  const supabase = await createClient();
  if (assignee) {
    const { data: member } = await supabase.from("organization_members")
      .select("profile_id").eq("org_id", org.orgId)
      .eq("profile_id", assignee).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!member) back(path, "error", "That assignee is not in this workspace. Nothing was changed.");
  }
  const result = await supabase.from("tasks")
    .update({ owner_id: assignee || null })
    .eq("id", taskId).eq("org_id", org.orgId).eq("project_id", projectId)
    .select("id");
  const failure = writeFailure(result, "Could not assign the task");
  if (failure) back(path, "error", `${failure} The task was NOT changed.`);
  if (assignee && assignee !== org.userId) {
    await supabase.from("notifications").insert({
      org_id: org.orgId, profile_id: assignee,
      title: "A project task was assigned to you", link: path,
    }).then(() => undefined, () => undefined);
  }
  revalidatePath(path); revalidatePath("/dashboard/projects");
  back(path, "done", assignee ? "Task assigned." : "Task unassigned.");
}

/* ---------------- People: org fields + self-service ---------------- */

/**
 * Manager, emergency contact and login-user link for an employee —
 * the columns existed since groups_200/core but no UI captured
 * them, so the org chart was a flat list and self-service had no
 * identity to attach to.
 */
export async function updateEmployeeOrg(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/people", "error", "Only owners, admins and managers can edit employees. Nothing was changed.");
  const employeeId = cleanText(formData.get("employee_id"), 60);
  const managerId = cleanText(formData.get("manager_id"), 60) || null;
  const profileId = cleanText(formData.get("profile_id"), 60) || null;
  if (managerId === employeeId)
    back("/dashboard/people", "error", "An employee cannot be their own manager. Nothing was changed.");
  const supabase = await createClient();
  if (managerId) {
    const { data } = await supabase.from("employees").select("id")
      .eq("id", managerId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!data) back("/dashboard/people", "error", "That manager is not an employee here. Nothing was changed.");
    // Reject cycles: walk up from the proposed manager.
    let cursor: string | null = managerId;
    for (let i = 0; i < 50 && cursor; i++) {
      if (cursor === employeeId)
        back("/dashboard/people", "error", "That would create a manager cycle. Nothing was changed.");
      const { data: row }: { data: { manager_id?: string | null } | null } =
        await supabase.from("employees")
        .select("manager_id").eq("id", cursor).eq("org_id", org.orgId)
        .maybeSingle().then((r) => r, () => ({ data: null }));
      cursor = (row as { manager_id?: string | null } | null)?.manager_id ?? null;
    }
  }
  if (profileId) {
    const { data } = await supabase.from("organization_members")
      .select("profile_id").eq("org_id", org.orgId)
      .eq("profile_id", profileId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!data) back("/dashboard/people", "error", "That login user is not a workspace member. Nothing was changed.");
  }
  const result = await supabase.from("employees").update({
    manager_id: managerId, profile_id: profileId,
    emergency_contact: cleanText(formData.get("emergency_contact"), 120) || null,
  }).eq("id", employeeId).eq("org_id", org.orgId).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error)
    back("/dashboard/people", "error",
      "Could not save — manager/emergency columns need the groups_200 migration. Nothing was changed.");
  const failure = writeFailure(result, "Could not save employee org fields");
  if (failure) back("/dashboard/people", "error", `${failure} Nothing was changed.`);
  revalidatePath("/dashboard/people");
  back("/dashboard/people", "done", "Manager, emergency contact and login link saved.");
}

/** The signed-in user's own employee record (profile link, else email). */
async function myEmployee(org: { orgId: string; userId: string }) {
  const supabase = await createClient();
  const byProfile = await supabase.from("employees").select("*")
    .eq("org_id", org.orgId).eq("profile_id", org.userId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (byProfile.data) return byProfile.data;
  const { data: me } = await supabase.from("profiles").select("email")
    .eq("id", org.userId).maybeSingle().then((r) => r, () => ({ data: null }));
  const email = (me as { email?: string } | null)?.email;
  if (!email) return null;
  const byEmail = await supabase.from("employees").select("*")
    .eq("org_id", org.orgId).ilike("email", email)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  return byEmail.data;
}

/**
 * Self-service leave: filed for *your* employee record only, with
 * working-day counting (Sundays + holidays not charged), overlap
 * rejection, and a mirror into the one approvals queue.
 */
export async function requestMyLeave(formData: FormData) {
  const org = await ctx();
  const employee = await myEmployee(org);
  if (!employee)
    back("/dashboard/people", "error",
      "No employee record is linked to your login yet — ask a manager to link it under Edit org fields. Nothing was filed.");
  const start = cleanText(formData.get("start_date"), 10);
  const end = cleanText(formData.get("end_date"), 10);
  const leaveType = cleanText(formData.get("leave_type"), 20) || "casual";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start)
    back("/dashboard/people", "error", "Pick a valid leave date range. Nothing was filed.");
  const supabase = await createClient();
  const [{ data: holidays }, { data: existing }] = await Promise.all([
    supabase.from("holidays").select("holiday_date")
      .eq("org_id", org.orgId).gte("holiday_date", start).lte("holiday_date", end)
      .then((r) => r, () => ({ data: null })),
    supabase.from("leave_requests").select("start_date, end_date, status")
      .eq("org_id", org.orgId).eq("employee_id", employee.id)
      .in("status", ["pending", "approved"])
      .then((r) => r, () => ({ data: null })),
  ]);
  const holidaySet = new Set(
    (holidays ?? []).map((h) => String(h.holiday_date).slice(0, 10)));
  const workingDays = leaveWorkingDays(start, end, holidaySet);
  if (workingDays === 0)
    back("/dashboard/people", "error",
      "That range is only Sundays/holidays — no leave days would be charged. Nothing was filed.");
  const clash = (existing ?? []).some((l) =>
    dateRangesOverlap(start, end, l.start_date, l.end_date));
  if (clash)
    back("/dashboard/people", "error",
      "You already have pending/approved leave overlapping those dates. Nothing was filed.");
  const { data, error } = await supabase.from("leave_requests").insert({
    org_id: org.orgId, employee_id: employee.id,
    leave_type: ["casual", "sick", "earned", "unpaid", "other"].includes(leaveType)
      ? leaveType : "casual",
    start_date: start, end_date: end,
    reason: cleanText(formData.get("reason"), 300) || null,
  }).select("id").single();
  if (error || !data)
    back("/dashboard/people", "error", `Could not file leave: ${error?.message ?? "unknown"}. Nothing was filed.`);
  await mirrorApproval(supabase, {
    orgId: org.orgId, sourceType: "leave_request", sourceId: data.id,
    title: `${employee.full_name} — ${leaveType} leave ${start} to ${end}`,
    detail: `${workingDays} working day(s) (Sundays/holidays not charged)`,
    requestedBy: org.userId,
  });
  revalidatePath("/dashboard/people"); revalidatePath("/dashboard/approvals");
  back("/dashboard/people", "done",
    `Leave filed for ${workingDays} working day(s) — it is in the Approvals queue for a manager.`);
}

/** Self-service attendance check-in for today (present/half day). */
export async function markMyAttendance(formData: FormData) {
  const org = await ctx();
  const employee = await myEmployee(org);
  if (!employee)
    back("/dashboard/people", "error",
      "No employee record is linked to your login yet — ask a manager to link it. Attendance was NOT marked.");
  const status = cleanText(formData.get("status"), 20);
  if (!["present", "half_day"].includes(status))
    back("/dashboard/people", "error", "Check-in can only mark present or half day. Nothing was marked.");
  const supabase = await createClient();
  const result = await supabase.from("attendance").upsert(
    { org_id: org.orgId, employee_id: employee.id, work_date: istToday(), status },
    { onConflict: "employee_id,work_date" },
  ).select("id");
  const failure = writeFailure(result, "Could not mark attendance");
  if (failure) back("/dashboard/people", "error", `${failure} Attendance was NOT marked.`);
  revalidatePath("/dashboard/people");
  back("/dashboard/people", "done",
    `Checked in as ${status.replace("_", " ")} for today.`);
}

/* ---------------- Approvals: change requests + approver ------------- */

/** Change requests were undecidable (audit §3.1) — now they decide
 *  here and in the one approvals queue (mirror closed either way). */
export async function decideChangeRequest(id: string, decision: "approved" | "rejected") {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/projects", "error", "Only owners, admins and managers can decide change requests. Nothing was changed.");
  if (!["approved", "rejected"].includes(decision))
    back("/dashboard/projects", "error", "Unknown decision. Nothing was changed.");
  const supabase = await createClient();
  const result = await supabase.from("change_requests")
    .update({ status: decision })
    .eq("id", id).eq("org_id", org.orgId).eq("status", "pending")
    .select("id, title, cost_paise");
  const failure = writeFailure(result, "Could not decide the change request");
  if (failure)
    back("/dashboard/projects", "error",
      `${failure} It may already have been decided — refresh to check.`);
  await closeApprovalMirror(supabase, {
    orgId: org.orgId, sourceType: "change_request", sourceId: id,
    decision, decidedBy: org.userId,
  });
  revalidatePath("/dashboard/projects"); revalidatePath("/dashboard/approvals");
  back("/dashboard/projects", "done",
    `Change request ${decision}${decision === "approved" && result.data?.[0]?.cost_paise
      ? ` — add ${result.data[0].cost_paise / 100} ₹ to the project budget/invoice in Books` : ""}.`);
}

/** Assign (or clear) the manager who should decide an approval. */
export async function assignApprover(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/approvals", "error", "Only owners, admins and managers can assign approvers. Nothing was changed.");
  const approvalId = cleanText(formData.get("approval_id"), 60);
  const approverId = cleanText(formData.get("approver_id"), 60) || null;
  const supabase = await createClient();
  if (approverId) {
    const { data } = await supabase.from("organization_members")
      .select("profile_id, role").eq("org_id", org.orgId)
      .eq("profile_id", approverId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!data || !["owner", "admin", "manager"].includes(data.role))
      back("/dashboard/approvals", "error", "Approver must be an owner, admin or manager here. Nothing was changed.");
  }
  const result = await supabase.from("approvals")
    .update({ approver_id: approverId })
    .eq("id", approvalId).eq("org_id", org.orgId).eq("status", "pending")
    .select("id, title")
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error) back("/dashboard/approvals", "error", MIGRATION);
  const failure = writeFailure(result, "Could not assign the approver");
  if (failure) back("/dashboard/approvals", "error", `${failure} Nothing was changed.`);
  if (approverId && approverId !== org.userId) {
    await supabase.from("notifications").insert({
      org_id: org.orgId, profile_id: approverId,
      title: "An approval is waiting for you",
      body: result.data?.[0]?.title ?? null, link: "/dashboard/approvals",
    }).then(() => undefined, () => undefined);
  }
  revalidatePath("/dashboard/approvals");
  back("/dashboard/approvals", "done",
    approverId ? "Approver assigned and notified." : "Approver cleared — any manager can decide.");
}

/* ---------------- Wiki: version restore ------------------------------ */

export async function restoreWikiVersion(versionId: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/help-internal", "error", "Only owners, admins and managers can restore wiki versions. Nothing was changed.");
  const supabase = await createClient();
  const { data: version } = await supabase.from("wiki_page_versions")
    .select("*").eq("id", versionId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!version) back("/dashboard/help-internal", "error", MIGRATION);
  const { data: current } = await supabase.from("wiki_pages")
    .select("title, body").eq("id", version.page_id).eq("org_id", org.orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (!current) back("/dashboard/help-internal", "error", "That wiki page no longer exists. Nothing was changed.");
  // Snapshot current before restoring, so restore is itself undoable.
  await supabase.from("wiki_page_versions").insert({
    org_id: org.orgId, page_id: version.page_id,
    title: current.title, body: current.body, edited_by: org.userId,
  }).then(() => undefined, () => undefined);
  const result = await supabase.from("wiki_pages")
    .update({
      title: version.title, body: version.body,
      updated_at: new Date().toISOString(),
    })
    .eq("id", version.page_id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not restore the version");
  if (failure) back("/dashboard/help-internal", "error", `${failure} The page was NOT changed.`);
  revalidatePath("/dashboard/help-internal");
  back("/dashboard/help-internal", "done", `Restored “${version.title}” to the selected version.`);
}
