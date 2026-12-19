"use server";

/** Depth batch 3 actions — People, Automation, Analytics, POS. */

import { createHash, randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { runWorkflowActions } from "@/lib/workflows";
import { emitSafe } from "@/lib/integration/emit";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}
const HINT = "Run migration 20261216230000_depth_batch3.sql in Supabase first.";

/* ================= PEOPLE: payroll =================
   India statutory (indicative): PF 12% of basic (cap ₹15,000 wage),
   ESI 0.75% if gross ≤ ₹21,000, PT ₹200 (₹0 if gross < ₹10,000),
   TDS slab estimate on annualised salary (new regime, std deduction). */

function tdsMonthly(grossPaise: number): number {
  const annual = grossPaise * 12 / 100; // rupees
  const taxable = Math.max(0, annual - 75000);
  const slabs: [number, number][] = [
    [400000, 0], [800000, 0.05], [1200000, 0.10], [1600000, 0.15],
    [2000000, 0.20], [2400000, 0.25], [Infinity, 0.30],
  ];
  let tax = 0, prev = 0;
  for (const [limit, rate] of slabs) {
    if (taxable > prev) tax += (Math.min(taxable, limit) - prev) * rate;
    prev = limit;
  }
  if (taxable <= 1200000) tax = 0; // 87A rebate (new regime)
  tax *= 1.04; // cess
  return Math.round(tax / 12 * 100);
}

export async function runPayroll(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers run payroll.");
  const month = cleanText(formData.get("month"), 7) ||
    new Date().toISOString().slice(0, 7);
  const supabase = await createClient();
  const { data: employees } = await supabase.from("employees")
    .select("id, full_name, salary_paise, basic_paise, pf_enabled, esi_enabled, status")
    .eq("org_id", org.orgId).eq("status", "active").limit(500)
    .then((r) => r, () => ({ data: null }));
  if (!employees?.length) {
    redirect("/dashboard/people?error=" + encodeURIComponent("Add active employees with salary first."));
  }
  const zeroSalary = employees.filter((e) => !(e.salary_paise > 0));
  if (zeroSalary.length === employees.length) {
    redirect("/dashboard/people?error=" + encodeURIComponent(
      "Payroll not run: every active employee has ₹0 salary. Edit each employee in the Team directory and set Monthly salary (₹) first."));
  }
  const [year, mon] = month.split("-").map(Number);
  const daysInMonth = new Date(year, mon, 0).getDate();
  const { data: attendance } = await supabase.from("attendance")
    .select("employee_id, status, work_date").eq("org_id", org.orgId)
    .gte("work_date", `${month}-01`).lte("work_date", `${month}-${daysInMonth}`)
    .limit(10000).then((r) => r, () => ({ data: null }));
  const absentBy = new Map<string, number>();
  for (const row of attendance ?? []) {
    if (row.status === "absent") absentBy.set(row.employee_id, (absentBy.get(row.employee_id) ?? 0) + 1);
    if (row.status === "half_day") absentBy.set(row.employee_id, (absentBy.get(row.employee_id) ?? 0) + 0.5);
  }
  const { data: run, error } = await supabase.from("payroll_runs").upsert({
    org_id: org.orgId, month, status: "draft",
  }, { onConflict: "org_id,month" }).select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (error || !run) redirect("/dashboard/people?error=" + encodeURIComponent(HINT));
  let totalNet = 0;
  const slips = employees.map((emp) => {
    const gross = emp.salary_paise ?? 0;
    const basic = emp.basic_paise > 0 ? emp.basic_paise : Math.round(gross * 0.5);
    const hra = Math.round(basic * 0.4);
    const allowances = Math.max(0, gross - basic - hra);
    const pf = (emp.pf_enabled ?? true)
      ? Math.round(Math.min(basic, 1500000) * 0.12) : 0;
    const esi = (emp.esi_enabled && gross <= 2100000)
      ? Math.round(gross * 0.0075) : 0;
    const pt = gross >= 1000000 ? 20000 : 0;
    const tds = tdsMonthly(gross);
    const lopDays = absentBy.get(emp.id) ?? 0;
    const lop = Math.round(gross / daysInMonth * lopDays);
    const net = Math.max(0, gross - pf - esi - pt - tds - lop);
    totalNet += net;
    return {
      org_id: org.orgId, run_id: run.id, employee_id: emp.id,
      employee_name: emp.full_name, basic_paise: basic, hra_paise: hra,
      allowances_paise: allowances, gross_paise: gross, pf_paise: pf,
      esi_paise: esi, pt_paise: pt, tds_paise: tds,
      lop_days: lopDays, lop_paise: lop, net_paise: net,
    };
  });
  const { error: slipError } = await supabase.from("payslips")
    .upsert(slips, { onConflict: "run_id,employee_id" });
  if (slipError) redirect("/dashboard/people?error=" + encodeURIComponent(HINT));
  await supabase.from("payroll_runs").update({ total_net_paise: totalNet })
    .eq("id", run.id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent(
    `Payroll for ${month} ready — ${slips.length} payslips, net ₹${(totalNet / 100).toLocaleString("en-IN")}.`));
}

export async function finalizePayroll(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const { data: updated, error } = await supabase.from("payroll_runs")
    .update({ status: "finalized" })
    .eq("id", cleanText(formData.get("run_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  if (error) redirect("/dashboard/people?error=" + encodeURIComponent(
    `Payroll not finalized: ${error.message}`));
  if (!updated || updated.length === 0) {
    redirect("/dashboard/people?error=" + encodeURIComponent("Payroll run not found — nothing was finalized."));
  }
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent("Payroll finalized — payslips locked."));
}

export async function assignShift(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("shifts").upsert({
    org_id: org.orgId,
    employee_id: cleanText(formData.get("employee_id"), 60),
    work_date: cleanText(formData.get("work_date"), 20),
    shift_name: cleanText(formData.get("shift_name"), 40) || "General",
    start_time: cleanText(formData.get("start_time"), 10) || "09:00",
    end_time: cleanText(formData.get("end_time"), 10) || "18:00",
  }, { onConflict: "employee_id,work_date" });
  if (error) redirect("/dashboard/people?error=" + encodeURIComponent(HINT));
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent("Shift assigned."));
}

/* ================= AUTOMATION: builder ================= */

export async function saveWorkflowSteps(workflowId: string, formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  let actions: unknown = [];
  try { actions = JSON.parse(String(formData.get("actions_json") ?? "[]")); } catch { /* empty */ }
  if (!Array.isArray(actions) || actions.length > 20) throw new Error("Invalid steps.");
  const supabase = await createClient();
  const { error } = await supabase.from("workflows").update({
    actions,
    conditions: {
      field: cleanText(formData.get("condition_field"), 60) || undefined,
      equals: cleanText(formData.get("condition_equals"), 120) || undefined,
    },
  }).eq("id", workflowId).eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/automation");
  redirect(`/dashboard/automation/${workflowId}?done=` + encodeURIComponent("Workflow saved."));
}

export async function testWorkflow(workflowId: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const { data: workflow } = await supabase.from("workflows")
    .select("actions").eq("id", workflowId).eq("org_id", org.orgId).maybeSingle();
  if (!workflow) redirect("/dashboard/automation");
  const svc = await createServiceClient().catch(() => null);
  if (!svc) redirect(`/dashboard/automation/${workflowId}?error=` +
    encodeURIComponent("SUPABASE_SECRET_KEY needed for test runs."));
  const results = await runWorkflowActions(
    svc, org.orgId,
    (Array.isArray(workflow.actions) ? workflow.actions : []) as { type: string }[],
    { id: null, email: "", phone: "", name: "Test record", owner_id: org.userId });
  await supabase.from("workflow_runs").insert({
    workflow_id: workflowId, status: "done",
    detail: { test: true, results },
  }).then(() => undefined, () => undefined);
  redirect(`/dashboard/automation/${workflowId}?done=` +
    encodeURIComponent(`Test run: ${results.join(" · ") || "no steps"}`));
}

export async function generateWebhookToken(workflowId: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const token = `ybz_${randomBytes(24).toString("base64url")}`;
  const hash = createHash("sha256").update(token).digest("hex");
  const supabase = await createClient();
  const { error } = await supabase.from("workflows")
    .update({ webhook_token_hash: hash })
    .eq("id", workflowId).eq("org_id", org.orgId)
    .then((r) => r, () => ({ error: { message: "x" } }));
  if (error) redirect(`/dashboard/automation/${workflowId}?error=` + encodeURIComponent(HINT));
  redirect(`/dashboard/automation/${workflowId}?token=${encodeURIComponent(token)}`);
}

/* ================= ANALYTICS: dashboards & targets ================= */

export async function saveDashboard(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 100);
  let widgets: unknown = [];
  try { widgets = JSON.parse(String(formData.get("widgets_json") ?? "[]")); } catch { /* empty */ }
  if (!name || !Array.isArray(widgets)) {
    redirect("/dashboard/reports?error=" + encodeURIComponent("Dashboard needs a name and widgets."));
  }
  const supabase = await createClient();
  const { error } = await supabase.from("analytics_dashboards").upsert({
    org_id: org.orgId, name, widgets,
  }, { onConflict: "org_id,name" });
  if (error) redirect("/dashboard/reports?error=" + encodeURIComponent(HINT));
  revalidatePath("/dashboard/reports");
  redirect("/dashboard/reports?done=" + encodeURIComponent(`Dashboard “${name}” saved.`));
}

export async function deleteDashboard(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const { data: deleted, error } = await supabase.from("analytics_dashboards").delete()
    .eq("id", cleanText(formData.get("dashboard_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  if (error) redirect("/dashboard/reports?error=" + encodeURIComponent(
    `Dashboard not deleted: ${error.message}`));
  if (!deleted || deleted.length === 0) {
    redirect("/dashboard/reports?error=" + encodeURIComponent("Dashboard not found — nothing was deleted."));
  }
  revalidatePath("/dashboard/reports");
  redirect("/dashboard/reports?done=" + encodeURIComponent("Dashboard deleted."));
}

export async function setKpiTarget(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const { error } = await supabase.from("kpi_targets").upsert({
    org_id: org.orgId,
    metric: cleanText(formData.get("metric"), 60),
    target: Number(formData.get("target")) || 0,
    period: "month",
  }, { onConflict: "org_id,metric,period" });
  if (error) redirect("/dashboard/reports?error=" + encodeURIComponent(HINT));
  revalidatePath("/dashboard/reports");
  redirect("/dashboard/reports?done=" + encodeURIComponent("KPI target set."));
}

/* ================= POS: tables & KOT orders ================= */

export async function createPosTable(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("pos_tables").insert({
    org_id: org.orgId,
    name: cleanText(formData.get("name"), 40),
    seats: Math.min(50, Math.max(1, Number(formData.get("seats")) || 4)),
  });
  if (error) redirect("/dashboard/pos?error=" + encodeURIComponent(
    error.message.includes("duplicate") ? "Table already exists." : HINT));
  revalidatePath("/dashboard/pos");
  redirect("/dashboard/pos?done=" + encodeURIComponent("Table added."));
}

export async function createPosOrder(formData: FormData) {
  const org = await ctx();
  const tableId = cleanText(formData.get("table_id"), 60) || null;
  const supabase = await createClient();
  let tableName = "Counter";
  if (tableId) {
    const { data: table } = await supabase.from("pos_tables")
      .select("name, status").eq("id", tableId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    tableName = table?.name ?? "Table";
    // Occupied table: open its existing order instead of starting a second.
    const { data: existing } = await supabase.from("pos_orders")
      .select("id").eq("org_id", org.orgId).eq("table_id", tableId)
      .in("status", ["open", "kot_sent", "billed"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (existing) redirect(`/dashboard/pos?order=${existing.id}`);
    await supabase.from("pos_tables").update({ status: "occupied" })
      .eq("id", tableId).eq("org_id", org.orgId)
      .then(() => undefined, () => undefined);
  }
  const { data: order, error } = await supabase.from("pos_orders").insert({
    org_id: org.orgId, table_id: tableId, table_name: tableName,
    customer_name: cleanText(formData.get("customer_name"), 80) || null,
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (error || !order) redirect("/dashboard/pos?error=" + encodeURIComponent(HINT));
  revalidatePath("/dashboard/pos");
  redirect(`/dashboard/pos?order=${order.id}`);
}

export async function addPosItem(formData: FormData) {
  const org = await ctx();
  const orderId = cleanText(formData.get("order_id"), 60);
  const productId = cleanText(formData.get("product_id"), 60);
  const qty = Math.max(1, Number(formData.get("qty")) || 1);
  const supabase = await createClient();
  const [{ data: order }, { data: product }] = await Promise.all([
    supabase.from("pos_orders").select("items, discount_paise")
      .eq("id", orderId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("products").select("name, price_paise")
      .eq("id", productId).eq("org_id", org.orgId).maybeSingle(),
  ]);
  if (!order || !product) redirect("/dashboard/pos");
  const items = (Array.isArray(order.items) ? order.items : []) as
    { name: string; qty: number; price_paise: number }[];
  const existing = items.find((i) => i.name === product.name);
  if (existing) existing.qty += qty;
  else items.push({ name: product.name, qty, price_paise: product.price_paise });
  const subtotal = items.reduce((s, i) => s + i.qty * i.price_paise, 0);
  const tax = Math.round((subtotal - (order.discount_paise ?? 0)) * 0.05);
  await supabase.from("pos_orders").update({
    items, subtotal_paise: subtotal, tax_paise: tax,
    total_paise: subtotal - (order.discount_paise ?? 0) + tax,
    updated_at: new Date().toISOString(),
  }).eq("id", orderId).eq("org_id", org.orgId);
  revalidatePath("/dashboard/pos");
  redirect(`/dashboard/pos?order=${orderId}`);
}

export async function sendKot(formData: FormData) {
  const org = await ctx();
  const orderId = cleanText(formData.get("order_id"), 60);
  const supabase = await createClient();
  await supabase.from("pos_orders").update({
    status: "kot_sent",
    kot_number: `KOT-${Date.now().toString().slice(-6)}`,
    updated_at: new Date().toISOString(),
  }).eq("id", orderId).eq("org_id", org.orgId);
  revalidatePath("/dashboard/pos");
  redirect(`/dashboard/pos?order=${orderId}&done=` +
    encodeURIComponent("KOT sent to kitchen 👨‍🍳"));
}

export async function settlePosOrder(formData: FormData) {
  const org = await ctx();
  const orderId = cleanText(formData.get("order_id"), 60);
  const mode = cleanText(formData.get("payment_mode"), 10);
  const split = Math.min(20, Math.max(1, Number(formData.get("split_count")) || 1));
  const discount = Math.round((Number(formData.get("discount_rupees")) || 0) * 100);
  const supabase = await createClient();
  const { data: order } = await supabase.from("pos_orders").select("*")
    .eq("id", orderId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!order) redirect("/dashboard/pos");
  if (order.status === "paid") {
    redirect("/dashboard/pos?error=" + encodeURIComponent("That bill is already settled."));
  }
  if (!["cash", "upi", "card", "khata"].includes(mode)) {
    redirect(`/dashboard/pos?order=${orderId}&error=` +
      encodeURIComponent("Choose a payment mode to settle."));
  }
  const tax = Math.round(Math.max(0, order.subtotal_paise - discount) * 0.05);
  const total = Math.max(0, order.subtotal_paise - discount) + tax;
  const { data: settled, error: settleError } = await supabase.from("pos_orders").update({
    status: "paid", payment_mode: mode, split_count: split,
    discount_paise: discount, tax_paise: tax, total_paise: total,
    updated_at: new Date().toISOString(),
  }).eq("id", orderId).eq("org_id", org.orgId).neq("status", "paid")
    .select("id").maybeSingle().then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (settleError || !settled) {
    redirect(`/dashboard/pos?order=${orderId}&error=` +
      encodeURIComponent("Could not settle the bill — nothing was charged. Try again."));
  }
  // Mirror into pos_sales so existing POS reports keep working. If the
  // mirror fails, reopen the order rather than losing the sale silently.
  const { error: mirrorError } = await supabase.from("pos_sales").insert({
    org_id: org.orgId, customer_name: order.customer_name,
    items_json: order.items, total_paise: total, payment_mode: mode,
    table_name: order.table_name, discount_paise: discount, tax_paise: tax,
    bill_number: `BILL-${Date.now().toString().slice(-6)}`,
  }).then((r) => r, () => ({ error: { message: "x" } }));
  if (mirrorError) {
    await supabase.from("pos_orders").update({ status: order.status })
      .eq("id", orderId).eq("org_id", org.orgId)
      .then(() => undefined, () => undefined);
    redirect(`/dashboard/pos?order=${orderId}&error=` +
      encodeURIComponent("Bill not settled: the sale could not be recorded. The order is still open — try again."));
  }
  // Domain event via outbox (Phase 6): POS order settled.
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "pos.order_settled",
    aggregateType: "pos_order", aggregateId: orderId,
    actorId: org.userId, idempotencyKey: `pos-settled:${orderId}`,
    payload: { total_paise: total, payment_mode: mode, table_name: order.table_name },
  });
  if (order.table_id) {
    const { error: tableError } = await supabase.from("pos_tables")
      .update({ status: "free" })
      .eq("id", order.table_id).eq("org_id", org.orgId)
      .then((r) => r, () => ({ error: { message: "x" } }));
    if (tableError) {
      revalidatePath("/dashboard/pos");
      redirect("/dashboard/pos?done=" + encodeURIComponent(
        `Bill settled ₹${(total / 100).toLocaleString("en-IN")} via ${mode} — but the table still shows occupied; tap it to check.`));
    }
  }
  revalidatePath("/dashboard/pos");
  redirect("/dashboard/pos?done=" + encodeURIComponent(
    `Bill settled ₹${(total / 100).toLocaleString("en-IN")}${split > 1 ? ` · ₹${(total / split / 100).toFixed(0)} × ${split} split` : ""} via ${mode}.`));
}
