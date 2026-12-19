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
import { getOrgContext, canManage } from "@/lib/org";
import { planById } from "@/lib/plans";
import { cleanText, isValidEmail } from "@/lib/security";
import { logAudit } from "@/lib/audit";
import { emitSafe } from "@/lib/integration/emit";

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
  const { count } = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("org_id", org.orgId);
  const number = `INV-${String((count ?? 0) + 1).padStart(4, "0")}`;

  const { data: invoice, error } = await supabase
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
  if (error) throw new Error(error.message);

  await supabase.from("invoice_items").insert({
    invoice_id: invoice.id,
    description,
    qty: 1,
    unit_price_paise: subtotal,
    gst_rate: taxPercent,
  }).then(() => undefined, () =>
    supabase.from("invoice_items").insert({
      invoice_id: invoice.id, description, qty: 1, unit_price_paise: subtotal,
    }).then(() => undefined, () => undefined));
  await auditSafe(org.orgId, org.userId, "invoice.created", "invoice", invoice.id);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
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
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.status === "paid") return;
  const { error } = await supabase
    .from("invoices")
    .update({
      status: "paid",
      amount_paid_paise: invoice.total_paise,
      paid_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  await auditSafe(org.orgId, org.userId, "invoice.paid", "invoice", id);
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "invoice.paid",
    aggregateType: "invoice", aggregateId: id,
    actorId: org.userId, idempotencyKey: `invoice-paid:${id}`,
    payload: { total_paise: invoice.total_paise },
  });
  revalidatePath("/dashboard/books");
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
  const { error } = await supabase.from("expenses").insert({
    org_id: org.orgId,
    owner_id: org.userId,
    category: allowed.includes(category) ? category : "other",
    description,
    amount_paise: amount,
    ...(spentOn ? { spent_on: spentOn, paid_at: spentOn } : {}),
    ...(["upi", "bank", "cash", "card"].includes(paymentMode)
      ? { payment_mode: paymentMode } : {}),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
}

/* ============================== PROJECTS =============================== */

export async function createProject(formData: FormData) {
  const org = await ctx();
  const name = cleanText(formData.get("name"), 120);
  if (!name) throw new Error("Project name is required.");
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .insert({
      org_id: org.orgId,
      owner_id: org.userId,
      name,
      description: cleanText(formData.get("description"), 500) || null,
      status: "active",
      due_date: cleanText(formData.get("due_date"), 10) || null,
      budget_paise: rupeesToPaise(formData.get("budget_rupees")),
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  await auditSafe(org.orgId, org.userId, "project.created", "project", data.id);
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects");
}

export async function updateProjectStatus(id: string, formData: FormData) {
  const org = await ctx();
  const status = cleanText(formData.get("status"), 20);
  if (!["planned", "active", "on_hold", "completed", "cancelled"].includes(status)) {
    throw new Error("Unknown project status.");
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("projects")
    .update({ status })
    .eq("id", id)
    .eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/projects");
}

export async function createProjectTask(projectId: string, formData: FormData) {
  const org = await ctx();
  const title = cleanText(formData.get("title"), 200);
  if (!title) throw new Error("Task title is required.");
  const supabase = await createClient();
  const { error } = await supabase.from("tasks").insert({
    org_id: org.orgId,
    owner_id: org.userId,
    project_id: projectId,
    title,
    priority: ["low", "medium", "high", "urgent"].includes(cleanText(formData.get("priority"), 10))
      ? cleanText(formData.get("priority"), 10)
      : "medium",
    due_at: cleanText(formData.get("due_date"), 10)
      ? new Date(`${cleanText(formData.get("due_date"), 10)}T23:59:59`).toISOString()
      : null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/projects");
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
  redirect("/dashboard/people");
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
  let { error } = await supabase.from("employees").update({
    ...base,
    pf_enabled: formData.get("pf_enabled") === "on",
    esi_enabled: formData.get("esi_enabled") === "on",
  }).eq("id", employeeId).eq("org_id", org.orgId);
  if (error) {
    ({ error } = await supabase.from("employees").update(base)
      .eq("id", employeeId).eq("org_id", org.orgId));
  }
  if (error) throw new Error(error.message);
  await auditSafe(org.orgId, org.userId, "employee.updated", "employee", employeeId);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent(`Saved ${fullName} — salary updated for payroll.`));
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
  const { error } = await supabase.from("leave_requests").insert({
    org_id: org.orgId,
    employee_id: employeeId,
    leave_type: ["casual", "sick", "earned", "unpaid", "other"].includes(leaveType) ? leaveType : "casual",
    start_date: start,
    end_date: end,
    reason: cleanText(formData.get("reason"), 300) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people");
}

export async function decideLeaveRequest(id: string, decision: "approved" | "rejected") {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can decide leave.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("leave_requests")
    .update({ status: decision })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .eq("status", "pending");
  if (error) throw new Error(error.message);
  await auditSafe(org.orgId, org.userId, `leave.${decision}`, "leave_request", id);
  revalidatePath("/dashboard/people");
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
  redirect(`/dashboard/forms/${inserted.data.id}/builder?done=` +
    encodeURIComponent("Draft form created — build it, preview, then Publish to go live."));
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
  const { error } = await supabase
    .from("web_forms")
    .update({ is_active: active })
    .eq("id", id)
    .eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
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
  const { error } = await supabase
    .from("products")
    .update({ stock_quantity: next })
    .eq("id", id)
    .eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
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
  const { error } = await supabase.from("products").insert({
    org_id: org.orgId,
    name,
    sku: cleanText(formData.get("sku"), 60) || null,
    price_paise: rupeesToPaise(formData.get("price_rupees")),
    stock_quantity: intIn(formData.get("stock_quantity"), 0, 1000000, 0),
    reorder_level: intIn(formData.get("reorder_level"), 0, 100000, 5),
    unit: cleanText(formData.get("unit"), 20) || "pcs",
    description: cleanText(formData.get("description"), 300) || null,
  });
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
  const { error } = await supabase
    .from("organizations")
    .delete()
    .eq("id", org.orgId);
  if (error) throw new Error(error.message);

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
  await supabase
    .from("notifications")
    .update({ is_read: true })
    .eq("org_id", org.orgId)
    .eq("profile_id", org.userId)
    .eq("is_read", false);
  revalidatePath("/dashboard/notifications");
}
