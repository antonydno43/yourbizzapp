"use server";

/**
 * Server actions for the YourBizz suite apps beyond CRM:
 * Books (invoices/expenses), Projects, People, Forms, Inventory.
 * Every action re-resolves the workspace server-side, validates and
 * length-caps input, enforces plan limits, and writes through the
 * member's own Supabase client so RLS remains the final guard.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { writeFailure as writeError } from "@/lib/write-check";
import { planById } from "@/lib/plans";
import { cleanText, isValidEmail } from "@/lib/security";
import { logAudit } from "@/lib/audit";
import { emitSafe } from "@/lib/integration/emit";
import { mirrorApproval, closeApprovalMirror } from "@/lib/approvals-core";
import { leaveWorkingDays, dateRangesOverlap } from "@/lib/service-work";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

function rupeesToPaise(v: FormDataEntryValue | null): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(Math.min(n, 100_000_000) * 100);
}

function intIn(v: FormDataEntryValue | null, min: number, max: number, fallback = 0): number {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Redirect back with an honest banner (?done green / ?error red). */
function back(path: string, kind: "done" | "error", message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(message)}`);
}


async function auditSafe(
  orgId: string,
  actorId: string,
  action: string,
  targetType: string,
  targetId?: string | null
) {
  try {
    const svc = await createServiceClient();
    await logAudit(svc, { orgId, actorId, action, targetType, targetId });
  } catch {
    /* audit must never fake-fail a saved record */
  }
}

/* ================================ BOOKS ================================ */

export async function createInvoice(formData: FormData) {
  const org = await ctx();
  const customerName = cleanText(formData.get("customer_name"), 120);
  const customerEmail = cleanText(formData.get("customer_email"), 254) || null;
  const description = cleanText(formData.get("description"), 200) || "Services";
  const subtotal = rupeesToPaise(formData.get("amount_rupees"));
  const taxPercent = intIn(formData.get("tax_percent"), 0, 100, 18);
  const dueDate = cleanText(formData.get("due_date"), 10) || null;
  const customerGstin = cleanText(formData.get("customer_gstin"), 15).toUpperCase() || null;
  const customerState = cleanText(formData.get("customer_state"), 60) || null;
  if (customerGstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(customerGstin)) {
    throw new Error("Customer GSTIN format is not valid (15 characters).");
  }
  if (!customerName) throw new Error("Customer name is required.");
  if (customerEmail && !isValidEmail(customerEmail)) throw new Error("Customer email is not valid.");
  if (subtotal <= 0) throw new Error("Invoice amount must be more than ₹0.");

  const tax = Math.round((subtotal * taxPercent) / 100);
  const supabase = await createClient();
  const { count, error: countError } = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("org_id", org.orgId);
  if (countError)
    back("/dashboard/books", "error", `Could not create invoice: ${countError.message} No invoice was created.`);

  // Number = count+1 can collide with a concurrent create (unique
  // org_id+number) or with gaps left by deleted invoices — retry the
  // next numbers instead of failing or, worse, claiming success.
  let invoice: { id: string } | null = null;
  let number = "";
  let insertError: { message: string; code?: string } | null = null;
  for (let attempt = 0; attempt < 10 && !invoice; attempt++) {
    number = `INV-${String((count ?? 0) + 1 + attempt).padStart(4, "0")}`;
    const inserted = await supabase
      .from("invoices")
      .insert({
        org_id: org.orgId,
        owner_id: org.userId,
        number,
        customer_name: customerName,
        customer_email: customerEmail,
        status: "sent",
        subtotal_paise: subtotal,
        tax_percent: taxPercent,
        tax_paise: tax,
        total_paise: subtotal + tax,
        due_date: dueDate,
        customer_gstin: customerGstin,
        customer_state: customerState,
      })
      .select("id")
      .single();
    if (!inserted.error && inserted.data) {
      invoice = inserted.data;
    } else {
      insertError = inserted.error;
      const collision = inserted.error?.code === "23505" ||
        /duplicate key|unique/i.test(inserted.error?.message ?? "");
      if (!collision) break;
    }
  }
  if (!invoice)
    back("/dashboard/books", "error",
      `Could not create invoice: ${insertError?.message ?? "unknown error"} No invoice was created.`);

  // Line item is part of the invoice, not decoration: if it cannot be
  // saved (gst_rate column may pre-date its migration, hence the retry
  // without it), roll the invoice back and say so.
  let itemError = (await supabase.from("invoice_items").insert({
    invoice_id: invoice!.id,
    description,
    qty: 1,
    unit_price_paise: subtotal,
    gst_rate: taxPercent,
  })).error;
  if (itemError) {
    itemError = (await supabase.from("invoice_items").insert({
      invoice_id: invoice!.id, description, qty: 1, unit_price_paise: subtotal,
    })).error;
  }
  if (itemError) {
    const rolledBack = await supabase.from("invoices").delete()
      .eq("id", invoice!.id).eq("org_id", org.orgId).select("id");
    const rollbackFailure = writeError(rolledBack, "rollback");
    back("/dashboard/books", "error",
      `Invoice ${number} was NOT created: its line item could not be saved (${itemError.message}).` +
      (rollbackFailure
        ? ` Warning: the empty invoice ${number} could not be removed either — delete it manually.`
        : " Nothing was left behind; you can safely retry."));
  }
  await auditSafe(org.orgId, org.userId, "invoice.created", "invoice", invoice!.id);
  revalidatePath("/dashboard/books");
  redirect(`/dashboard/books?done=${encodeURIComponent(`Invoice ${number} created.`)}&highlight=${invoice!.id}&created=1`);
}

export async function markInvoicePaid(id: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: invoice } = await supabase
    .from("invoices")
    .select("total_paise, status")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!invoice) back("/dashboard/books", "error", "Invoice not found. Nothing was changed.");
  if (invoice!.status === "cancelled")
    back("/dashboard/books", "error", "This invoice is void (cancelled) — it cannot be marked paid. Nothing was changed.");
  if (invoice!.status === "paid")
    back("/dashboard/books", "done", "Invoice is already paid — nothing changed.");
  const paidResult = await supabase
    .from("invoices")
    .update({
      status: "paid",
      amount_paid_paise: invoice!.total_paise,
      paid_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .select("id");
  const paidFailure = writeError(paidResult, "Could not mark invoice paid");
  if (paidFailure) back("/dashboard/books", "error", `${paidFailure} The invoice was NOT marked paid.`);
  await auditSafe(org.orgId, org.userId, "invoice.paid", "invoice", id);
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "invoice.paid",
    aggregateType: "invoice", aggregateId: id,
    actorId: org.userId, idempotencyKey: `invoice-paid:${id}`,
    payload: { total_paise: invoice!.total_paise },
  });
  revalidatePath("/dashboard/books");
  back("/dashboard/books", "done", "Invoice marked paid.");
}

/** Void = status 'cancelled' (the status check constraint has no
 *  'void'). Paid invoices cannot be voided — that would rewrite
 *  collected money; already-void is reported, not re-voided. */
export async function voidInvoice(id: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/books", "error", "Only owners, admins and managers can void invoices. Nothing was changed.");
  const supabase = await createClient();
  const { data: invoice } = await supabase.from("invoices")
    .select("number, status").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!invoice) back("/dashboard/books", "error", "Invoice not found. Nothing was changed.");
  if (invoice!.status === "paid")
    back("/dashboard/books", "error", `Invoice ${invoice!.number} is paid and cannot be voided. Nothing was changed.`);
  if (invoice!.status === "cancelled")
    back("/dashboard/books", "error", `Invoice ${invoice!.number} is already void. Nothing was changed.`);
  const result = await supabase.from("invoices")
    .update({ status: "cancelled" })
    .eq("id", id).eq("org_id", org.orgId)
    .neq("status", "paid").neq("status", "cancelled").select("id");
  const failure = writeError(result, "Could not void invoice");
  if (failure) back("/dashboard/books", "error", `${failure} The invoice was NOT voided.`);
  await auditSafe(org.orgId, org.userId, "invoice.voided", "invoice", id);
  revalidatePath("/dashboard/books"); revalidatePath(`/dashboard/books/${id}`);
  back("/dashboard/books", "done", `Invoice ${invoice!.number} voided.`);
}

export async function deleteExpense(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/books", "error", "You don't have permission to delete expenses. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("expenses").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete expense");
  if (failure) back("/dashboard/books", "error", `${failure} The expense was NOT deleted.`);
  await auditSafe(org.orgId, org.userId, "expense.deleted", "expense", id);
  revalidatePath("/dashboard/books");
  back("/dashboard/books", "done", "Expense deleted.");
}

export async function createExpense(formData: FormData) {
  const org = await ctx();
  const description = cleanText(formData.get("description"), 200);
  const category = cleanText(formData.get("category"), 30) || "other";
  const amount = rupeesToPaise(formData.get("amount_rupees"));
  const spentOn = cleanText(formData.get("spent_on"), 10) || undefined;
  const paymentMode = cleanText(formData.get("payment_mode"), 10);
  if (!description) throw new Error("Expense description is required.");
  if (amount <= 0) throw new Error("Expense amount must be more than ₹0.");
  const allowed = ["rent", "salary", "marketing", "software", "travel", "utilities", "inventory", "tax", "other"];
  const supabase = await createClient();
  const { data, error } = await supabase.from("expenses").insert({
    org_id: org.orgId,
    owner_id: org.userId,
    category: allowed.includes(category) ? category : "other",
    description,
    amount_paise: amount,
    ...(spentOn ? { spent_on: spentOn, paid_at: spentOn } : {}),
    ...(["upi", "bank", "cash", "card"].includes(paymentMode)
      ? { payment_mode: paymentMode } : {}),
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create expense.");
  revalidatePath("/dashboard/books");
  redirect(`/dashboard/books?done=${encodeURIComponent("Expense recorded.")}&highlight=${data.id}&created=1`);
}

/* ============================== PROJECTS =============================== */

export async function createProject(formData: FormData) {
  const org = await ctx();
  const name = cleanText(formData.get("name"), 120);
  if (!name) throw new Error("Project name is required.");
  const supabase = await createClient();
  // CRM link (Phase 3-B): account/deal validated in-org; a deal
  // also fills its account so delivery inherits the customer.
  const accountId = cleanText(formData.get("account_id"), 60) || null;
  const dealId = cleanText(formData.get("deal_id"), 60) || null;
  let dealAccountId: string | null = null;
  if (accountId) {
    const { data: account } = await supabase.from("accounts").select("id")
      .eq("id", accountId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!account) throw new Error("That account is not in this workspace. Project was NOT created.");
  }
  if (dealId) {
    const { data: deal } = await supabase.from("deals")
      .select("id, account_id").eq("id", dealId).eq("org_id", org.orgId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (!deal) throw new Error("That deal is not in this workspace. Project was NOT created.");
    dealAccountId = (deal as { account_id?: string | null }).account_id ?? null;
  }
  const baseProject = {
    org_id: org.orgId,
    owner_id: org.userId,
    name,
    description: cleanText(formData.get("description"), 500) || null,
    status: "active",
    due_date: cleanText(formData.get("due_date"), 10) || null,
    budget_paise: rupeesToPaise(formData.get("budget_rupees")),
    account_id: accountId ?? dealAccountId,
  };
  let { data, error } = await supabase.from("projects")
    .insert({ ...baseProject, deal_id: dealId }).select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (error && /deal_id|column|schema cache|pre-migration/i.test(error.message)) {
    // Pre-20261223243000: project + account link still save.
    ({ data, error } = await supabase.from("projects")
      .insert(baseProject).select("id").single());
  }
  if (error || !data) throw new Error(error?.message ?? "Could not create project.");
  await auditSafe(org.orgId, org.userId, "project.created", "project", data.id);
  revalidatePath("/dashboard/projects");
  redirect(`/dashboard/projects?done=${encodeURIComponent("Project created.")}&highlight=${data.id}&created=1`);
}

export async function updateProjectStatus(id: string, formData: FormData) {
  const org = await ctx();
  const status = cleanText(formData.get("status"), 20);
  if (!["planned", "active", "on_hold", "completed", "cancelled"].includes(status)) {
    throw new Error("Unknown project status.");
  }
  const supabase = await createClient();
  const result = await supabase
    .from("projects")
    .update({ status })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .select("id");
  const failure = writeError(result, "Could not update project status");
  if (failure) back("/dashboard/projects", "error", `${failure} The project was NOT changed.`);
  revalidatePath("/dashboard/projects"); revalidatePath(`/dashboard/projects/${id}`);
  back("/dashboard/projects", "done", `Project marked ${status.replace("_", " ")}.`);
}

/** Core project fields. Status-only changes keep using
 *  updateProjectStatus; this is the full edit form. */
export async function updateProject(id: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/projects/${id}`;
  if (org.role === "viewer")
    back(path, "error", "Viewers cannot change projects. Nothing was changed.");
  const name = cleanText(formData.get("name"), 160);
  if (!name) back(path, "error", "Project name is required. Nothing was changed.");
  const status = cleanText(formData.get("status"), 20);
  const startDate = cleanText(formData.get("start_date"), 10) || null;
  const dueDate = cleanText(formData.get("due_date"), 10) || null;
  if (startDate && dueDate && dueDate < startDate)
    back(path, "error", "Due date cannot be before the start date. Nothing was changed.");
  const supabase = await createClient();
  const base = {
    name,
    description: cleanText(formData.get("description"), 1000) || null,
    status: ["planned", "active", "on_hold", "completed", "cancelled"].includes(status) ? status : "active",
    start_date: startDate,
    due_date: dueDate,
    budget_paise: rupeesToPaise(formData.get("budget_rupees")),
  };
  let result = await supabase.from("projects")
    .update({ ...base, client_name: cleanText(formData.get("client_name"), 160) || null })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  if (result.error && /client_name|column|schema cache/i.test(result.error.message)) {
    // client_name arrives with the depth-batch-2 migration.
    result = await supabase.from("projects").update(base)
      .eq("id", id).eq("org_id", org.orgId).select("id");
  }
  const failure = writeError(result, "Could not update project");
  if (failure) back(path, "error", `${failure} The project was NOT changed.`);
  await auditSafe(org.orgId, org.userId, "project.updated", "project", id);
  revalidatePath("/dashboard/projects"); revalidatePath(path);
  back(path, "done", "Project updated.");
}

export async function createProjectTask(projectId: string, formData: FormData) {
  const org = await ctx();
  const title = cleanText(formData.get("title"), 200);
  if (!title) throw new Error("Task title is required.");
  const supabase = await createClient();
  const assignee = cleanText(formData.get("assignee_id"), 60) || null;
  if (assignee) {
    const { data: member } = await supabase.from("organization_members")
      .select("profile_id").eq("org_id", org.orgId)
      .eq("profile_id", assignee).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!member) throw new Error("That assignee is not in this workspace. Task was NOT created.");
  }
  const { data: projectRow } = await supabase.from("projects").select("id")
    .eq("id", projectId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!projectRow) throw new Error("Project not found in this workspace. Task was NOT created.");
  const taskBase = {
    org_id: org.orgId,
    owner_id: assignee ?? org.userId,
    project_id: projectId,
    title,
    description: cleanText(formData.get("description"), 1000) || null,
    priority: ["low", "medium", "high", "urgent"].includes(cleanText(formData.get("priority"), 10))
      ? cleanText(formData.get("priority"), 10)
      : "medium",
    due_at: cleanText(formData.get("due_date"), 10)
      ? new Date(`${cleanText(formData.get("due_date"), 10)}T23:59:59`).toISOString()
      : null,
  };
  let { error } = await supabase.from("tasks").insert({
    ...taskBase,
    start_date: cleanText(formData.get("start_date"), 10) || null,
  }).then((r) => r, () => ({ error: { message: "pre-migration" } }));
  if (error && /start_date|description|column|schema cache|pre-migration/i.test(error.message)) {
    const { description: _d, ...coreTask } = taskBase;
    ({ error } = await supabase.from("tasks").insert(coreTask));
  }
  if (error) throw new Error(error.message);
  if (assignee && assignee !== org.userId) {
    await supabase.from("notifications").insert({
      org_id: org.orgId, profile_id: assignee,
      title: `Project task assigned: ${title}`,
      link: `/dashboard/projects/${projectId}`,
    }).then(() => undefined, () => undefined);
  }
  revalidatePath("/dashboard/projects");
  revalidatePath(`/dashboard/projects/${projectId}`);
}

/* ================================ PEOPLE =============================== */

export async function createEmployee(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add employees.");
  const fullName = cleanText(formData.get("full_name"), 120);
  const email = cleanText(formData.get("email"), 254) || null;
  if (!fullName) throw new Error("Employee name is required.");
  if (email && !isValidEmail(email)) throw new Error("Employee email is not valid.");
  const supabase = await createClient();
  const base = {
    org_id: org.orgId,
    full_name: fullName,
    email,
    phone: cleanText(formData.get("phone"), 20) || null,
    department: cleanText(formData.get("department"), 60) || null,
    job_title: cleanText(formData.get("job_title"), 80) || null,
    joined_on: cleanText(formData.get("joined_on"), 10) || null,
    salary_paise: rupeesToPaise(formData.get("salary_rupees")),
    basic_paise: rupeesToPaise(formData.get("basic_rupees")),
  };
  let { data, error } = await supabase.from("employees").insert({
    ...base,
    pf_enabled: formData.get("pf_enabled") === "on",
    esi_enabled: formData.get("esi_enabled") === "on",
  }).select("id").single();
  if (error) {
    // pf_enabled/esi_enabled arrive with the depth-batch-3 migration.
    ({ data, error } = await supabase.from("employees").insert(base).select("id").single());
  }
  if (error || !data) throw new Error(error?.message ?? "Could not add employee.");
  await auditSafe(org.orgId, org.userId, "employee.created", "employee", data.id);
  revalidatePath("/dashboard/people");
  redirect(`/dashboard/people?done=${encodeURIComponent("Employee added.")}&highlight=${data.id}&created=1`);
}

export async function updateEmployee(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can edit employees.");
  const employeeId = cleanText(formData.get("employee_id"), 60);
  const fullName = cleanText(formData.get("full_name"), 120);
  const email = cleanText(formData.get("email"), 254) || null;
  if (!employeeId || !fullName) throw new Error("Employee name is required.");
  if (email && !isValidEmail(email)) throw new Error("Employee email is not valid.");
  const supabase = await createClient();
  const base = {
    full_name: fullName,
    email,
    phone: cleanText(formData.get("phone"), 20) || null,
    department: cleanText(formData.get("department"), 60) || null,
    job_title: cleanText(formData.get("job_title"), 80) || null,
    salary_paise: rupeesToPaise(formData.get("salary_rupees")),
    basic_paise: rupeesToPaise(formData.get("basic_rupees")),
  };
  let result = await supabase.from("employees").update({
    ...base,
    pf_enabled: formData.get("pf_enabled") === "on",
    esi_enabled: formData.get("esi_enabled") === "on",
  }).eq("id", employeeId).eq("org_id", org.orgId).select("id");
  if (result.error && /pf_enabled|esi_enabled|column|schema cache/i.test(result.error.message)) {
    result = await supabase.from("employees").update(base)
      .eq("id", employeeId).eq("org_id", org.orgId).select("id");
  }
  const failure = writeError(result, "Could not update employee");
  if (failure) back("/dashboard/people", "error", `${failure} The employee was NOT changed.`);
  await auditSafe(org.orgId, org.userId, "employee.updated", "employee", employeeId);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent(`Saved ${fullName} — salary updated for payroll.`));
}


/** Deactivate = status 'exited' (the status check constraint);
 *  the record, leave and payroll history stay. Reactivate reverses
 *  it so deactivation is never a one-way trap. */
export async function deactivateEmployee(id: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/people", "error", "Only owners, admins and managers can deactivate employees. Nothing was changed.");
  const supabase = await createClient();
  const result = await supabase.from("employees")
    .update({ status: "exited" })
    .eq("id", id).eq("org_id", org.orgId).neq("status", "exited").select("id, full_name");
  const failure = writeError(result, "Could not deactivate employee");
  if (failure) back("/dashboard/people", "error", `${failure} The employee was NOT deactivated (they may already be exited).`);
  await auditSafe(org.orgId, org.userId, "employee.deactivated", "employee", id);
  revalidatePath("/dashboard/people");
  back("/dashboard/people", "done", "Employee deactivated (marked exited). Their records stay for payroll history.");
}

export async function reactivateEmployee(id: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/people", "error", "Only owners, admins and managers can reactivate employees. Nothing was changed.");
  const supabase = await createClient();
  const result = await supabase.from("employees")
    .update({ status: "active" })
    .eq("id", id).eq("org_id", org.orgId).eq("status", "exited").select("id");
  const failure = writeError(result, "Could not reactivate employee");
  if (failure) back("/dashboard/people", "error", `${failure} The employee was NOT reactivated.`);
  await auditSafe(org.orgId, org.userId, "employee.reactivated", "employee", id);
  revalidatePath("/dashboard/people");
  back("/dashboard/people", "done", "Employee reactivated.");
}

export async function createLeaveRequest(formData: FormData) {
  const org = await ctx();
  const employeeId = cleanText(formData.get("employee_id"), 40);
  const start = cleanText(formData.get("start_date"), 10);
  const end = cleanText(formData.get("end_date"), 10);
  const leaveType = cleanText(formData.get("leave_type"), 20) || "casual";
  if (!employeeId || !start || !end) throw new Error("Employee and leave dates are required.");
  if (end < start) throw new Error("Leave end date cannot be before the start date.");
  const supabase = await createClient();
  const { data: employee } = await supabase.from("employees")
    .select("id, full_name, profile_id")
    .eq("id", employeeId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!employee) throw new Error("Employee not found in this workspace. Leave was NOT filed.");
  const [{ data: holidays }, { data: existing }] = await Promise.all([
    supabase.from("holidays").select("holiday_date")
      .eq("org_id", org.orgId).gte("holiday_date", start).lte("holiday_date", end)
      .then((r) => r, () => ({ data: null })),
    supabase.from("leave_requests").select("start_date, end_date")
      .eq("org_id", org.orgId).eq("employee_id", employeeId)
      .in("status", ["pending", "approved"])
      .then((r) => r, () => ({ data: null })),
  ]);
  if ((existing ?? []).some((l) => dateRangesOverlap(start, end, l.start_date, l.end_date)))
    throw new Error("That employee already has pending/approved leave overlapping those dates. Leave was NOT filed.");
  const workingDays = leaveWorkingDays(start, end, new Set(
    (holidays ?? []).map((h) => String(h.holiday_date).slice(0, 10))));
  if (workingDays === 0)
    throw new Error("That range is only Sundays/holidays — no leave days would be charged. Leave was NOT filed.");
  const { data: leave, error } = await supabase.from("leave_requests").insert({
    org_id: org.orgId,
    employee_id: employeeId,
    leave_type: ["casual", "sick", "earned", "unpaid", "other"].includes(leaveType) ? leaveType : "casual",
    start_date: start,
    end_date: end,
    reason: cleanText(formData.get("reason"), 300) || null,
  }).select("id").single();
  if (error || !leave) throw new Error(error?.message ?? "Could not file leave.");
  // One approvals queue (Phase 3-B): mirror with the employee's
  // login as requester when linked, so self-approval stays blocked
  // without locking out a manager who filed it for them.
  await mirrorApproval(supabase, {
    orgId: org.orgId, sourceType: "leave_request", sourceId: leave.id,
    title: `${employee.full_name} — ${leaveType} leave ${start} to ${end}`,
    detail: `${workingDays} working day(s) (Sundays/holidays not charged)`,
    requestedBy: (employee as { profile_id?: string | null }).profile_id ?? null,
  });
  revalidatePath("/dashboard/people");
  revalidatePath("/dashboard/approvals");
  redirect("/dashboard/people?done=" + encodeURIComponent(
    `Leave filed for ${workingDays} working day(s) — pending in Approvals.`));
}

export async function decideLeaveRequest(id: string, decision: "approved" | "rejected") {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can decide leave.");
  const supabase = await createClient();
  if (!["approved", "rejected"].includes(decision))
    throw new Error(`Unknown leave decision "${decision}". Nothing was changed.`);
  const result = await supabase
    .from("leave_requests")
    .update({ status: decision })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .eq("status", "pending")
    .select("id");
  const failure = writeError(result, "Could not decide the leave request");
  if (failure)
    throw new Error(`${failure} It may already have been decided — refresh to check.`);
  await auditSafe(org.orgId, org.userId, `leave.${decision}`, "leave_request", id);
  await closeApprovalMirror(supabase, {
    orgId: org.orgId, sourceType: "leave_request", sourceId: id,
    decision, decidedBy: org.userId,
  });
  revalidatePath("/dashboard/people");
  revalidatePath("/dashboard/approvals");
}

/* ================================ FORMS ================================ */

export async function createWebForm(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can create forms.");
  const name = cleanText(formData.get("name"), 80);
  if (!name) throw new Error("Form name is required.");

  const supabase = await createClient();
  const { count } = await supabase
    .from("web_forms")
    .select("id", { count: "exact", head: true })
    .eq("org_id", org.orgId);
  const limit = planById(org.effectivePlan).forms;
  if ((count ?? 0) >= limit) {
    throw new Error(
      `Your ${planById(org.effectivePlan).name} plan includes ${limit} web form${limit === 1 ? "" : "s"}. Upgrade in Billing to add more.`
    );
  }

  const baseSlug =
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "form";
  const slug = `${org.orgSlug}-${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
  // Phase 3: new forms start as drafts; Publish makes them live.
  const headline = cleanText(formData.get("headline"), 160) || null;
  let inserted = await supabase.from("web_forms")
    .insert({ org_id: org.orgId, name, slug, headline, is_active: false, status: "draft" })
    .select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "column" } }));
  if (inserted.error) {
    // Pre-migration fallback (still not live: is_active=false).
    inserted = await supabase.from("web_forms")
      .insert({ org_id: org.orgId, name, slug, headline, is_active: false })
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
  }
  if (inserted.error || !inserted.data)
    throw new Error(inserted.error?.message ?? "Could not create the form.");
  await auditSafe(org.orgId, org.userId, "form.created", "web_form", inserted.data.id);
  revalidatePath("/dashboard/forms");
  redirect(`/dashboard/forms/${inserted.data.id}/builder?created=1`);
}

export async function toggleWebForm(id: string, active: boolean) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can change forms.");
  const supabase = await createClient();
  // Pause/resume only applies to published forms; a draft goes live
  // through Publish (validation + version snapshot), never by toggle.
  if (active) {
    const { data: form } = await supabase.from("web_forms")
      .select("status").eq("id", id).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    const status = (form as { status?: string } | null)?.status;
    if (status && status !== "published")
      redirect("/dashboard/forms?error=" + encodeURIComponent(
        "This form is a draft — open the builder and Publish it to go live."));
  }
  const result = await supabase
    .from("web_forms")
    .update({ is_active: active })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .select("id");
  const failure = writeError(result, active ? "Could not resume the form" : "Could not pause the form");
  if (failure) throw new Error(`${failure} Nothing was changed.`);
  revalidatePath("/dashboard/forms");
}

/* ============================== INVENTORY ============================== */

export async function adjustStock(id: string, formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can adjust stock.");
  const delta = intIn(formData.get("delta"), -100000, 100000, 0);
  if (delta === 0) throw new Error("Enter a stock change, for example +10 or -2.");
  const supabase = await createClient();
  const { data: product } = await supabase
    .from("products")
    .select("name, stock_quantity, reorder_level")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!product) throw new Error("Product not found.");
  const before = product.stock_quantity ?? 0;
  const reorderLevel = product.reorder_level ?? 5;
  const next = Math.max(0, before + delta);
  const result = await supabase
    .from("products")
    .update({ stock_quantity: next })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .eq("stock_quantity", before)
    .select("id");
  const failure = writeError(result, "Could not adjust stock");
  if (failure) throw new Error(`${failure} Stock was NOT changed — refresh and retry.`);
  // Low-stock alert event only on crossing into low territory, so
  // Automation is not spammed by every adjustment while already low.
  if (before > reorderLevel && next <= reorderLevel) {
    await emitSafe(supabase, {
      orgId: org.orgId, eventType: "inventory.low_stock",
      aggregateType: "product", aggregateId: id,
      actorId: org.userId,
      payload: {
        name: product.name, stock_quantity: next,
        reorder_level: reorderLevel,
      },
    });
  }
  revalidatePath("/dashboard/inventory");
}

export async function createInventoryItem(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add inventory.");
  const name = cleanText(formData.get("name"), 120);
  if (!name) throw new Error("Item name is required.");
  const supabase = await createClient();
  const baseRow = {
    org_id: org.orgId,
    name,
    sku: cleanText(formData.get("sku"), 60) || null,
    price_paise: rupeesToPaise(formData.get("price_rupees")),
    stock_quantity: intIn(formData.get("stock_quantity"), 0, 1000000, 0),
    reorder_level: intIn(formData.get("reorder_level"), 0, 100000, 5),
    unit: cleanText(formData.get("unit"), 20) || "pcs",
    description: cleanText(formData.get("description"), 300) || null,
  };
  const gstRaw = formData.get("gst_percent");
  let { error } = await supabase.from("products").insert({
    ...baseRow,
    cost_price_paise: rupeesToPaise(formData.get("cost_rupees")),
    gst_rate: gstRaw === null || String(gstRaw) === "" ? null
      : Math.min(100, Math.max(0, Number(gstRaw) || 0)),
    hsn_code: cleanText(formData.get("hsn_code"), 12) || null,
  });
  if (error) {
    // Pre-Phase-3/page-flows columns absent: keep the item, say so via
    // the redirect done message below is not possible on throw path,
    // so retry core-only and surface cost/GST loss in the URL.
    ({ error } = await supabase.from("products").insert(baseRow));
    if (!error && (formData.get("cost_rupees") || gstRaw))
      redirect("/dashboard/inventory?done=" + encodeURIComponent(
        `Item "${name}" added, but cost price/GST rate were NOT saved — run migration 20261223235000_phase3_finance_ops.sql.`));
  }
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory");
}

/* ===================== CROSS-APP INTEGRATION ===================== */

/**
 * Quote → Invoice (CRM × Books): one click turns an accepted quote
 * into a GST invoice with the same line items, linked by quote_id.
 * Idempotent — converting twice returns the existing invoice.
 */
export async function convertQuoteToInvoice(quoteId: string) {
  const org = await ctx();
  const supabase = await createClient();
  // Shared with the approval-bound Books tool (Phase 4); this legacy
  // one-click path keeps its exact behaviour: invoice status "sent".
  const { createInvoiceFromQuote } = await import(
    "@/lib/integration/quote-invoice"
  );
  const result = await createInvoiceFromQuote(supabase, {
    orgId: org.orgId, userId: org.userId, quoteId, status: "sent",
  });
  if (!result.alreadyExisted) {
    await auditSafe(org.orgId, org.userId, "invoice.created_from_quote", "invoice", result.invoiceId);
    const svc = await createServiceClient().catch(() => null);
    if (svc) {
      const { emitAndProcess } = await import("@/lib/integration/events");
      await emitAndProcess(svc, {
        orgId: org.orgId, eventType: "invoice.created",
        aggregateType: "invoice", aggregateId: result.invoiceId,
        actorId: org.userId,
        idempotencyKey: `invoice-from-quote:${quoteId}`,
        payload: { number: result.number, quote_id: quoteId, status: result.status },
      }).catch(() => undefined);
    }
  }
  revalidatePath("/dashboard/books");
  revalidatePath(`/dashboard/quotes/${quoteId}`);
  redirect("/dashboard/books");
}

/** Seed the default pipeline for workspaces created before seeding worked. */
export async function seedDefaultPipeline() {
  const org = await ctx();
  const supabase = await createClient();
  const { count } = await supabase
    .from("deal_stages")
    .select("id", { count: "exact", head: true })
    .eq("org_id", org.orgId);
  if (!count) {
    const stages = [
      { name: "Qualification", position: 0, probability_default: 10 },
      { name: "Needs Analysis", position: 1, probability_default: 25 },
      { name: "Proposal", position: 2, probability_default: 50 },
      { name: "Negotiation", position: 3, probability_default: 75 },
      { name: "Closed Won", position: 4, probability_default: 100, is_closed_won: true },
      { name: "Closed Lost", position: 5, probability_default: 0, is_closed_lost: true },
    ];
    const { error } = await supabase
      .from("deal_stages")
      .insert(stages.map((s) => ({ org_id: org.orgId, ...s })));
    if (error) throw new Error(error.message);
  }
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/settings");
  revalidatePath("/dashboard/deals");
}

/**
 * Delete the current workspace (owner only, name must be typed to
 * confirm). Everything in it cascades. Switches to another workspace
 * if one exists, otherwise back to onboarding. This is how duplicate
 * or test workspaces get cleaned up safely.
 */
export async function deleteWorkspace(formData: FormData) {
  const org = await ctx();
  if (org.role !== "owner") throw new Error("Only the workspace owner can delete it.");
  const confirm = cleanText(formData.get("confirm_name"), 120);
  if (confirm.toLowerCase() !== org.orgName.trim().toLowerCase()) {
    redirect("/dashboard/settings?error=" + encodeURIComponent(
      "Workspace name did not match — nothing was deleted."));
  }
  const supabase = await createClient();
  const { data: others } = await supabase
    .from("organization_members")
    .select("org_id")
    .eq("profile_id", org.userId)
    .neq("org_id", org.orgId)
    .limit(1);
  const result = await supabase
    .from("organizations")
    .delete()
    .eq("id", org.orgId)
    .select("id");
  const failure = writeError(result, "Could not delete the workspace");
  if (failure)
    redirect("/dashboard/settings?error=" + encodeURIComponent(
      `${failure} The workspace was NOT deleted.`));

  const { cookies } = await import("next/headers");
  const jar = await cookies();
  if (others && others.length > 0) {
    jar.set("yourbizz_org_id", others[0].org_id, {
      path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax",
    });
    redirect("/dashboard");
  }
  jar.delete("yourbizz_org_id");
  redirect("/onboarding");
}

/** Mark all of my notifications in this workspace as read. */
export async function markNotificationsRead() {
  const org = await ctx();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notifications")
    .update({ is_read: true })
    .eq("org_id", org.orgId)
    .eq("profile_id", org.userId)
    .eq("is_read", false)
    .select("id");
  if (error)
    back("/dashboard/notifications", "error",
      `Could not mark notifications as read: ${error.message} Nothing was changed.`);
  revalidatePath("/dashboard/notifications");
  const n = data?.length ?? 0;
  back("/dashboard/notifications", "done",
    n === 0 ? "No unread notifications — you are all caught up."
      : `Marked ${n} notification${n === 1 ? "" : "s"} as read.`);
}
