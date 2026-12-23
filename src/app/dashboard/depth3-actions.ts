"use server";

/** Depth batch 3 actions — People, Automation, Analytics, POS. */

import { createHash, randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { dryRunWorkflow, runWorkflowActions } from "@/lib/workflows";
import { emitSafe } from "@/lib/integration/emit";
import { writeFailure } from "@/lib/write-check";
import { resolveCustomerLink } from "@/lib/crm-lifecycle";
import { processOutbox } from "@/lib/integration/events";
import { WORKFLOW_TRIGGERS } from "@/lib/integration/events-core";
import {
  checkFlow, flowErrors, flowWarnings, normalizeStep, parseConditions,
  serializeConditions, type WorkflowStep,
} from "./automation/flow";
import { recipeByKey } from "./automation/recipes";
import { checkWorkflowLimit } from "@/lib/plan-limits";
import { posTax } from "@/lib/finance-ops";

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
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    redirect("/dashboard/people?error=" + encodeURIComponent(
      "Payroll month must be YYYY-MM. Payroll was NOT run."));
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
  // Finalized payroll is locked (MASTER_AUDIT §2.5): re-running the
  // month must never overwrite finalized payslips or reset the run
  // to draft. Check first, then claim conditionally on still-draft
  // so a finalize racing this run also wins.
  const { data: existingRun, error: existingError } = await supabase
    .from("payroll_runs").select("id, status")
    .eq("org_id", org.orgId).eq("month", month).maybeSingle()
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (existingError) redirect("/dashboard/people?error=" + encodeURIComponent(HINT));
  if (existingRun?.status === "finalized")
    redirect("/dashboard/people?error=" + encodeURIComponent(
      `Payroll for ${month} is finalized and locked — payslips were NOT changed. Run a different month, or correct via a new adjustment outside payroll.`));
  let run: { id: string } | null = null;
  if (existingRun) {
    const claimed = await supabase.from("payroll_runs")
      .update({ status: "draft" })
      .eq("id", existingRun.id).eq("org_id", org.orgId).eq("status", "draft")
      .select("id");
    if (!claimed.data?.length)
      redirect("/dashboard/people?error=" + encodeURIComponent(
        `Payroll for ${month} was just finalized and is locked — payslips were NOT changed.`));
    run = { id: existingRun.id };
  } else {
    const inserted = await supabase.from("payroll_runs")
      .insert({ org_id: org.orgId, month, status: "draft" })
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (inserted.error || !inserted.data)
      redirect("/dashboard/people?error=" + encodeURIComponent(
        "Payroll could not be started (the month may have just been created by someone else) — reload People and check before re-running. " + HINT));
    run = inserted.data;
  }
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
  const slipResult = await supabase.from("payslips")
    .upsert(slips, { onConflict: "run_id,employee_id" }).select("id");
  const slipFailure = writeFailure(slipResult, "Could not save payslips",
    { expected: slips.length, noun: "payslips" });
  if (slipFailure) redirect("/dashboard/people?error=" + encodeURIComponent(
    slipResult.error ? HINT : `${slipFailure} Payroll was NOT completed.`));
  const totalResult = await supabase.from("payroll_runs")
    .update({ total_net_paise: totalNet })
    .eq("id", run.id).eq("org_id", org.orgId).select("id");
  revalidatePath("/dashboard/people");
  redirect(writeFailure(totalResult, "total")
    ? "/dashboard/people?error=" + encodeURIComponent(
        `Payslips for ${month} were saved, but the payroll run total could not be updated — re-run payroll to fix the total.`)
    : "/dashboard/people?done=" + encodeURIComponent(
        `Payroll for ${month} ready — ${slips.length} payslips, net ₹${(totalNet / 100).toLocaleString("en-IN")}.`));
}

export async function finalizePayroll(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  // Only a draft can be finalized; an already-finalized run stays
  // locked exactly as it was (no silent re-finalize).
  const { data: updated, error } = await supabase.from("payroll_runs")
    .update({ status: "finalized" })
    .eq("id", cleanText(formData.get("run_id"), 60)).eq("org_id", org.orgId)
    .eq("status", "draft")
    .select("id");
  if (error) redirect("/dashboard/people?error=" + encodeURIComponent(
    `Payroll not finalized: ${error.message}`));
  if (!updated || updated.length === 0) {
    redirect("/dashboard/people?error=" + encodeURIComponent(
      "Payroll run not found, or already finalized and locked — nothing was changed."));
  }
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent("Payroll finalized — payslips locked."));
}

export async function assignShift(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/people?error=" + encodeURIComponent(
      "Only owners, admins and managers can assign shifts. Nothing was changed."));
  const employeeId = cleanText(formData.get("employee_id"), 60);
  const workDate = cleanText(formData.get("work_date"), 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate))
    redirect("/dashboard/people?error=" + encodeURIComponent(
      "Shift date must be a valid date. Nothing was changed."));
  const supabase = await createClient();
  const { data: employee } = await supabase.from("employees").select("id")
    .eq("id", employeeId).eq("org_id", org.orgId).maybeSingle();
  if (!employee)
    redirect("/dashboard/people?error=" + encodeURIComponent(
      "Employee not found in this workspace. Nothing was changed."));
  const result = await supabase.from("shifts").upsert({
    org_id: org.orgId, employee_id: employeeId, work_date: workDate,
    shift_name: cleanText(formData.get("shift_name"), 40) || "General",
    start_time: cleanText(formData.get("start_time"), 10) || "09:00",
    end_time: cleanText(formData.get("end_time"), 10) || "18:00",
  }, { onConflict: "employee_id,work_date" }).select("id");
  const failure = writeFailure(result, "Could not assign the shift");
  if (failure) redirect("/dashboard/people?error=" + encodeURIComponent(
    result.error ? HINT : `${failure} Nothing was changed.`));
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent("Shift assigned."));
}

/* ================= AUTOMATION: builder =================
   Unified create/edit save path. The flow checker runs server-side
   too — the client checker is UX, this is the gate: errors always
   block, warnings block enabling (or saving an already-active
   workflow) unless the user ticked the acknowledgement. */

function parseBuilderForm(formData: FormData) {
  let actions: WorkflowStep[] = [];
  try {
    const parsed = JSON.parse(String(formData.get("actions_json") ?? "[]"));
    if (Array.isArray(parsed)) actions = parsed as WorkflowStep[];
  } catch { /* invalid JSON -> checker reports no steps */ }
  let conditionsRaw: unknown = null;
  try { conditionsRaw = JSON.parse(String(formData.get("conditions_json") ?? "null")); } catch { /* legacy below */ }
  if (!conditionsRaw && formData.get("condition_field")) {
    conditionsRaw = {
      field: cleanText(formData.get("condition_field"), 60),
      equals: cleanText(formData.get("condition_equals"), 120),
    };
  }
  return {
    name: cleanText(formData.get("name"), 120),
    trigger: cleanText(formData.get("trigger_event"), 60),
    conditions: parseConditions(conditionsRaw),
    steps: actions.slice(0, 20).map(normalizeStep),
    intent: cleanText(formData.get("intent"), 20) || "save",
    ackWarnings: formData.get("ack_warnings") === "on",
  };
}

/** Returns an error message when the flow must not be saved/enabled. */
function flowGate(
  input: ReturnType<typeof parseBuilderForm>,
  opts: { enabling: boolean },
): string | null {
  const issues = checkFlow({
    name: input.name, trigger: input.trigger,
    conditions: input.conditions, steps: input.steps,
    knownTriggers: WORKFLOW_TRIGGERS,
  });
  const errors = flowErrors(issues);
  if (errors.length)
    return `Not saved — flow checker: ${errors.map((e) => e.message).join(" ")}`;
  const warnings = flowWarnings(issues);
  if (opts.enabling && warnings.length && !input.ackWarnings)
    return `Not enabled — ${warnings.length} flow-checker warning(s) need acknowledgement: ` +
      warnings.map((w) => w.message).join(" ");
  return null;
}

export async function createWorkflowFromBuilder(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      "Only owners, admins and managers can create workflows. Nothing was created."));
  const input = parseBuilderForm(formData);
  const gate = flowGate(input, { enabling: input.intent === "enable" });
  if (gate) redirect("/dashboard/automation?error=" + encodeURIComponent(gate));
  const supabase = await createClient();
  const workflowGate = await checkWorkflowLimit(supabase, org.orgId, org.effectivePlan);
  if (!workflowGate.allowed)
    redirect("/dashboard/automation?error=" + encodeURIComponent(workflowGate.message!));
  const { data: created, error } = await supabase.from("workflows").insert({
    org_id: org.orgId, name: input.name, trigger_event: input.trigger,
    conditions: serializeConditions(input.conditions), actions: input.steps,
    is_active: input.intent === "enable",
  }).select("id").single();
  if (error || !created)
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      `Workflow not created: ${error?.message ?? "insert failed"}`));
  revalidatePath("/dashboard/automation");
  redirect(`/dashboard/automation/${created.id}?done=` + encodeURIComponent(
    input.intent === "enable"
      ? `“${input.name}” created and enabled — it fires on ${input.trigger}.`
      : `“${input.name}” saved as a paused draft — review it, dry-run it, then enable.`));
}

export async function saveWorkflowSteps(workflowId: string, formData: FormData) {
  const org = await ctx();
  const back = `/dashboard/automation/${workflowId}`;
  if (!canManage(org.role))
    redirect(`${back}?error=` + encodeURIComponent(
      "Only owners, admins and managers can edit workflows. Nothing was changed."));
  const supabase = await createClient();
  const { data: existing } = await supabase.from("workflows")
    .select("name, trigger_event, is_active").eq("id", workflowId)
    .eq("org_id", org.orgId).maybeSingle();
  if (!existing) redirect("/dashboard/automation?error=" + encodeURIComponent(
    "Workflow not found in this workspace — nothing was changed."));
  const input = parseBuilderForm(formData);
  // Older callers posted only steps + condition; keep their name/trigger.
  if (!input.name) input.name = existing.name;
  if (!input.trigger) input.trigger = existing.trigger_event;
  const enabling = input.intent === "enable" || existing.is_active;
  const gate = flowGate(input, { enabling });
  if (gate) redirect(`${back}?error=` + encodeURIComponent(gate));
  const { data: updated, error } = await supabase.from("workflows").update({
    name: input.name, trigger_event: input.trigger,
    actions: input.steps, conditions: serializeConditions(input.conditions),
    ...(input.intent === "enable" ? { is_active: true } : {}),
  }).eq("id", workflowId).eq("org_id", org.orgId).select("id");
  if (error || !updated?.length)
    redirect(`${back}?error=` + encodeURIComponent(
      `Workflow not saved: ${error?.message ?? "row not updated"}`));
  revalidatePath("/dashboard/automation");
  redirect(`${back}?done=` + encodeURIComponent(
    input.intent === "enable"
      ? `“${input.name}” saved and enabled.`
      : `“${input.name}” saved${existing.is_active ? " (still active)" : " (still paused)"}.`));
}

/** Enable/pause with the flow checker in front of enabling. */
export async function setWorkflowActive(workflowId: string, active: boolean) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      "Only owners, admins and managers can change workflows. Nothing was changed."));
  const supabase = await createClient();
  const { data: workflow } = await supabase.from("workflows")
    .select("name, trigger_event, conditions, actions")
    .eq("id", workflowId).eq("org_id", org.orgId).maybeSingle();
  if (!workflow) redirect("/dashboard/automation?error=" + encodeURIComponent(
    "Workflow not found in this workspace — nothing was changed."));
  if (active) {
    const issues = checkFlow({
      name: workflow.name, trigger: workflow.trigger_event,
      conditions: parseConditions(workflow.conditions),
      steps: (Array.isArray(workflow.actions) ? workflow.actions : []) as WorkflowStep[],
      knownTriggers: WORKFLOW_TRIGGERS,
    });
    const errors = flowErrors(issues);
    if (errors.length)
      redirect(`/dashboard/automation/${workflowId}?error=` + encodeURIComponent(
        `Not enabled — flow checker: ${errors.map((e) => e.message).join(" ")} Fix it in the builder, then enable.`));
    const warnings = flowWarnings(issues);
    if (warnings.length)
      redirect(`/dashboard/automation/${workflowId}?error=` + encodeURIComponent(
        `Not enabled yet — review ${warnings.length} flow-checker warning(s) in the builder below, ` +
        `tick “I understand the warnings”, then Save & enable. First: ${warnings[0].message}`));
  }
  const { data: updated, error } = await supabase.from("workflows")
    .update({ is_active: active }).eq("id", workflowId)
    .eq("org_id", org.orgId).select("id");
  if (error || !updated?.length)
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      `Workflow not ${active ? "enabled" : "paused"}: ${error?.message ?? "row not updated"}`));
  revalidatePath("/dashboard/automation");
  redirect("/dashboard/automation?done=" + encodeURIComponent(
    active ? `“${workflow.name}” enabled — it fires on ${workflow.trigger_event}.`
           : `“${workflow.name}” paused — it will not fire until resumed.`));
}

export async function cloneWorkflow(workflowId: string) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      "Only owners, admins and managers can clone workflows. Nothing was created."));
  const supabase = await createClient();
  const { data: source } = await supabase.from("workflows")
    .select("name, trigger_event, conditions, actions")
    .eq("id", workflowId).eq("org_id", org.orgId).maybeSingle();
  if (!source) redirect("/dashboard/automation?error=" + encodeURIComponent(
    "Workflow not found in this workspace — nothing was cloned."));
  const workflowGate = await checkWorkflowLimit(supabase, org.orgId, org.effectivePlan);
  if (!workflowGate.allowed)
    redirect("/dashboard/automation?error=" + encodeURIComponent(workflowGate.message!));
  const { data: created, error } = await supabase.from("workflows").insert({
    org_id: org.orgId, name: `${source.name} (copy)`.slice(0, 120),
    trigger_event: source.trigger_event, conditions: source.conditions,
    actions: source.actions, is_active: false,
  }).select("id").single();
  if (error || !created)
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      `Workflow not cloned: ${error?.message ?? "insert failed"}`));
  revalidatePath("/dashboard/automation");
  redirect(`/dashboard/automation/${created.id}?done=` + encodeURIComponent(
    `Cloned as “${source.name} (copy)” — paused draft, review before enabling.`));
}

/** Recipes install as paused drafts for review — never active. */
export async function installWorkflowRecipe(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      "Only owners, admins and managers can install recipes. Nothing was created."));
  const recipe = recipeByKey(cleanText(formData.get("recipe"), 60));
  if (!recipe) redirect("/dashboard/automation?error=" + encodeURIComponent(
    "Unknown recipe — nothing was installed."));
  const supabase = await createClient();
  const { data: existing } = await supabase.from("workflows")
    .select("id").eq("org_id", org.orgId).eq("name", recipe.name).maybeSingle();
  if (existing)
    redirect(`/dashboard/automation/${existing.id}?done=` + encodeURIComponent(
      `“${recipe.name}” is already installed — opened it instead of creating a duplicate.`));
  const workflowGate = await checkWorkflowLimit(supabase, org.orgId, org.effectivePlan);
  if (!workflowGate.allowed)
    redirect("/dashboard/automation?error=" + encodeURIComponent(workflowGate.message!));
  const { data: created, error } = await supabase.from("workflows").insert({
    org_id: org.orgId, name: recipe.name, trigger_event: recipe.trigger,
    conditions: serializeConditions(recipe.conditions),
    actions: recipe.steps.map(normalizeStep), is_active: false,
  }).select("id").single();
  if (error || !created)
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      `Recipe not installed: ${error?.message ?? "insert failed"}`));
  revalidatePath("/dashboard/automation");
  redirect(`/dashboard/automation/${created.id}?done=` + encodeURIComponent(
    `Recipe installed as a PAUSED draft — ${recipe.note}`));
}

/**
 * Dry-run preview via the ENGINE's simulator (zero writes/sends):
 * conditions, merge-tag rendering, consent flags and per-step
 * outcomes exactly as a live fire would evaluate them.
 */
export async function dryRunWorkflowPreview(input: {
  trigger: string;
  conditions: unknown;
  steps: WorkflowStep[];
  record: Record<string, string>;
}) {
  await ctx();
  const steps = (Array.isArray(input.steps) ? input.steps : [])
    .slice(0, 20).map(normalizeStep);
  const result = dryRunWorkflow({
    conditions: serializeConditions(parseConditions(input.conditions)),
    actions: steps,
    record: { id: "sample-record", ...input.record },
    triggerEvent: cleanText(input.trigger, 60),
  });
  return {
    conditionPass: result.conditions.matched,
    conditionLines: result.conditions.detail,
    steps: result.steps.map((step) => ({
      n: step.index + 1,
      label: step.type,
      status: step.status,
      detail: step.detail,
      rendered: step.rendered ?? {},
      missingTags: step.missingTags,
    })),
  };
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
  const dry = dryRunWorkflow({
    actions: (Array.isArray(workflow.actions) ? workflow.actions : []) as { type: string }[],
    record: { id: null, email: "", phone: "", name: "Test record", owner_id: org.userId },
  });
  const results = dry.results;
  const failed = results.some((r) => r.startsWith("failed") || r.startsWith("unknown"));
  await supabase.from("workflow_runs").insert({
    workflow_id: workflowId, status: failed ? "failed" : "done",
    detail: { test: true, results },
  }).then(() => undefined, () => undefined);
  redirect(`/dashboard/automation/${workflowId}?${failed ? "error" : "done"}=` +
    encodeURIComponent(`Dry run (simulated, nothing sent or created): ${results.join(" · ") || "no steps"}`));
}

/**
 * Resubmit a failed run: re-runs the workflow's current steps
 * against the original record (re-fetched org-scoped from the likely
 * tables). Honest limits: steps that already succeeded will run
 * again, so duplicates (tasks/messages) are possible — the UI says so.
 */
export async function resubmitWorkflowRun(runId: string) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      "Only owners, admins and managers can resubmit runs. Nothing was re-run."));
  const supabase = await createClient();
  const { data: run } = await supabase.from("workflow_runs")
    .select("id, workflow_id, record_id, status, workflows!inner(org_id, name, actions)")
    .eq("id", runId).eq("workflows.org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!run)
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      "Run not found in this workspace — nothing was re-run."));
  const workflow = run.workflows as unknown as { name: string; actions: unknown };
  const back = `/dashboard/automation/${run.workflow_id}`;
  const svc = await createServiceClient().catch(() => null);
  if (!svc) redirect(`${back}?error=` + encodeURIComponent(
    "SUPABASE_SECRET_KEY needed to resubmit runs — nothing was re-run."));
  let record: Record<string, unknown> = { id: run.record_id, owner_id: org.userId };
  if (run.record_id) {
    for (const table of ["leads", "deals", "cases", "invoices", "contacts", "bookings", "pos_orders", "custom_records"]) {
      const { data } = await svc.from(table).select("*")
        .eq("id", run.record_id).eq("org_id", org.orgId).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (data) { record = data as Record<string, unknown>; break; }
    }
  }
  const results = await runWorkflowActions(
    svc, org.orgId,
    (Array.isArray(workflow.actions) ? workflow.actions : []) as { type: string }[],
    record);
  const failed = results.some((r) => r.startsWith("failed") || r.startsWith("unknown"));
  await supabase.from("workflow_runs").insert({
    workflow_id: run.workflow_id, record_id: run.record_id,
    status: failed ? "failed" : "done",
    detail: { resubmit_of: runId, results },
  }).then(() => undefined, () => undefined);
  revalidatePath("/dashboard/automation");
  redirect(`${back}?${failed ? "error" : "done"}=` + encodeURIComponent(
    `Resubmitted “${workflow.name}”: ${results.join(" · ") || "no steps"}`));
}

/**
 * Retry a failed/dead outbox row: reset it to pending (service role —
 * members only have SELECT on event_outbox) and deliver it now.
 * Claim-first dedupe in the workflows consumer means a retry never
 * re-runs a workflow that already handled the event.
 */
export async function retryOutboxEvent(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/automation?error=" + encodeURIComponent(
      "Only owners, admins and managers can retry deliveries. Nothing was changed."));
  const outboxId = cleanText(formData.get("outbox_id"), 60);
  const svc = await createServiceClient().catch(() => null);
  if (!svc) redirect("/dashboard/automation?error=" + encodeURIComponent(
    "SUPABASE_SECRET_KEY needed to retry deliveries — nothing was changed."));
  const { data: row } = await svc.from("event_outbox")
    .select("id, event_id, consumer, status")
    .eq("id", outboxId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!row) redirect("/dashboard/automation?error=" + encodeURIComponent(
    "Delivery not found in this workspace — nothing was changed."));
  if (row.status === "done")
    redirect("/dashboard/automation?done=" + encodeURIComponent(
      "That delivery already succeeded — nothing to retry."));
  const result = await svc.from("event_outbox").update({
    status: "pending", attempts: 0, locked_at: null, last_error: null,
    next_attempt_at: new Date().toISOString(),
  }).eq("id", outboxId).eq("org_id", org.orgId).neq("status", "done").select("id");
  const failure = writeFailure(result, "Retry not queued");
  if (failure) redirect("/dashboard/automation?error=" + encodeURIComponent(
    `${failure} Nothing was changed.`));
  let outcome = "queued — the retry sweeper will deliver it";
  try {
    const summary = await processOutbox(svc, { eventId: row.event_id, limit: 5 });
    if (summary.done) outcome = "delivered ✓";
    else if (summary.dead) outcome = "failed again and moved to dead-letter — see the error below";
    else if (summary.failed) outcome = "failed again — it will keep retrying with backoff";
  } catch { /* stays pending for the sweeper */ }
  revalidatePath("/dashboard/automation");
  redirect("/dashboard/automation?done=" + encodeURIComponent(
    `Retry for “${row.consumer}” delivery: ${outcome}.`));
}

export async function generateWebhookToken(workflowId: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const token = `ybz_${randomBytes(24).toString("base64url")}`;
  const hash = createHash("sha256").update(token).digest("hex");
  const supabase = await createClient();
  const result = await supabase.from("workflows")
    .update({ webhook_token_hash: hash })
    .eq("id", workflowId).eq("org_id", org.orgId).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  const failure = writeFailure(result, "Could not generate the webhook token");
  if (failure) redirect(`/dashboard/automation/${workflowId}?error=` + encodeURIComponent(
    result.error ? HINT : `${failure} No token was created.`));
  redirect(`/dashboard/automation/${workflowId}?token=${encodeURIComponent(token)}`);
}

/* ================= ANALYTICS: dashboards & targets ================= */

export async function saveDashboard(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 100);
  let widgets: unknown = [];
  try { widgets = JSON.parse(String(formData.get("widgets_json") ?? "[]")); } catch { /* empty */ }
  if (!name || !Array.isArray(widgets) || widgets.length > 50) {
    redirect("/dashboard/reports?error=" + encodeURIComponent("Dashboard needs a name and at most 50 widgets. Nothing was saved."));
  }
  const supabase = await createClient();
  const result = await supabase.from("analytics_dashboards").upsert({
    org_id: org.orgId, name, widgets,
  }, { onConflict: "org_id,name" }).select("id");
  const failure = writeFailure(result, "Could not save the dashboard");
  if (failure) redirect("/dashboard/reports?error=" + encodeURIComponent(
    result.error ? HINT : `${failure} Nothing was saved.`));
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
  const metric = cleanText(formData.get("metric"), 60);
  const target = Number(formData.get("target"));
  if (!metric || !Number.isFinite(target))
    redirect("/dashboard/reports?error=" + encodeURIComponent(
      "KPI target needs a metric and a numeric target. Nothing was saved."));
  const result = await supabase.from("kpi_targets").upsert({
    org_id: org.orgId, metric, target, period: "month",
  }, { onConflict: "org_id,metric,period" }).select("id");
  const failure = writeFailure(result, "Could not set the KPI target");
  if (failure) redirect("/dashboard/reports?error=" + encodeURIComponent(
    result.error ? HINT : `${failure} Nothing was saved.`));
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
    if (!table)
      redirect("/dashboard/pos?error=" + encodeURIComponent(
        "That table is not in this workspace — no order was started."));
    if (existing) redirect(`/dashboard/pos?order=${existing.id}`);
    const occupied = await supabase.from("pos_tables").update({ status: "occupied" })
      .eq("id", tableId).eq("org_id", org.orgId).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (writeFailure(occupied, "occupy"))
      redirect("/dashboard/pos?error=" + encodeURIComponent(
        "The table could not be marked occupied — no order was started. Refresh and retry."));
  }
  const customerEmail = cleanText(formData.get("customer_email"), 254) || null;
  const customerPhone = cleanText(formData.get("customer_phone"), 20) || null;
  const orderLink = await resolveCustomerLink(supabase, org.orgId, {
    email: customerEmail, phone: customerPhone,
    contactId: cleanText(formData.get("contact_id"), 60) || null,
    accountId: cleanText(formData.get("account_id"), 60) || null,
    leadId: cleanText(formData.get("lead_id"), 60) || null,
  });
  const orderRow = {
    org_id: org.orgId, table_id: tableId, table_name: tableName,
    customer_name: cleanText(formData.get("customer_name"), 80) || null,
  };
  let orderResult = await supabase.from("pos_orders").insert({
    ...orderRow,
    contact_id: orderLink.contactId, account_id: orderLink.accountId,
    lead_id: orderLink.leadId,
    customer_email: customerEmail, customer_phone: customerPhone,
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (orderResult.error) {
    // Pre-migration shapes: contact/email/phone (page-flows), then core.
    orderResult = await supabase.from("pos_orders").insert({
      ...orderRow, contact_id: orderLink.contactId,
      customer_email: customerEmail, customer_phone: customerPhone,
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (orderResult.error) {
      orderResult = await supabase.from("pos_orders").insert(orderRow)
        .select("id").single().then((r) => r, () => ({ data: null, error: { message: "x" } }));
    }
  }
  const { data: order, error } = orderResult;
  if (error || !order) redirect("/dashboard/pos?error=" + encodeURIComponent(HINT));
  revalidatePath("/dashboard/pos");
  redirect(`/dashboard/pos?order=${order.id}`);
}

export async function addPosItem(formData: FormData) {
  const org = await ctx();
  const orderId = cleanText(formData.get("order_id"), 60);
  const productId = cleanText(formData.get("product_id"), 60);
  const qty = Math.min(1000, Math.max(1, Math.trunc(Number(formData.get("qty")) || 1)));
  const supabase = await createClient();
  const [{ data: order }, { data: productLookup }] = await Promise.all([
    supabase.from("pos_orders").select("items, discount_paise, status")
      .eq("id", orderId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("products").select("id, name, price_paise, gst_rate")
      .eq("id", productId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
  ]);
  let productRow = productLookup as { id: string; name: string; price_paise: number; gst_rate?: number | null } | null;
  if (order && !productRow) {
    // gst_rate may pre-date its migration; retry without it.
    const retry = await supabase.from("products").select("id, name, price_paise")
      .eq("id", productId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    productRow = retry.data;
  }
  if (!order || !productRow)
    redirect("/dashboard/pos?error=" + encodeURIComponent("Order or item not found — nothing was added."));
  const product = productRow!;
  if (order.status === "paid")
    redirect(`/dashboard/pos?order=${orderId}&error=` + encodeURIComponent("That bill is already settled — items cannot be added."));
  const items = (Array.isArray(order.items) ? order.items : []) as
    { name: string; qty: number; price_paise: number; product_id?: string; gst_rate?: number | null }[];
  // Keep the catalogue link so settling can deduct the right stock;
  // legacy lines without one are matched by exact name at settle.
  const existing = items.find((i) => i.product_id === product.id || i.name === product.name);
  if (existing) { existing.qty += qty; existing.product_id = product.id; }
  else items.push({ name: product.name, qty, price_paise: product.price_paise, product_id: product.id, gst_rate: product.gst_rate ?? null });
  // Per-item GST from the product (Phase 3-A), same rule as quick sale.
  const calc = posTax(items, order.discount_paise ?? 0);
  const subtotal = calc.subtotalPaise;
  const tax = calc.taxPaise;
  const result = await supabase.from("pos_orders").update({
    items, subtotal_paise: subtotal, tax_paise: tax,
    total_paise: subtotal - (order.discount_paise ?? 0) + tax,
    updated_at: new Date().toISOString(),
  }).eq("id", orderId).eq("org_id", org.orgId).neq("status", "paid").select("id");
  const failure = writeFailure(result, "Could not add the item");
  if (failure)
    redirect(`/dashboard/pos?order=${orderId}&error=` + encodeURIComponent(`${failure} The item was NOT added.`));
  revalidatePath("/dashboard/pos");
  redirect(`/dashboard/pos?order=${orderId}`);
}

export async function sendKot(formData: FormData) {
  const org = await ctx();
  const orderId = cleanText(formData.get("order_id"), 60);
  const supabase = await createClient();
  const result = await supabase.from("pos_orders").update({
    status: "kot_sent",
    kot_number: `KOT-${Date.now().toString().slice(-6)}`,
    updated_at: new Date().toISOString(),
  }).eq("id", orderId).eq("org_id", org.orgId).neq("status", "paid").select("id");
  const failure = writeFailure(result, "Could not send the KOT");
  if (failure)
    redirect(`/dashboard/pos?order=${orderId}&error=` + encodeURIComponent(`${failure} The KOT was NOT sent.`));
  revalidatePath("/dashboard/pos");
  redirect(`/dashboard/pos?order=${orderId}&done=` +
    encodeURIComponent("KOT sent to kitchen 👨‍🍳"));
}


/* ---- Phase 4: POS -> Inventory + Books ----
 * After a bill settles (or a quick sale records), deduct stock for
 * items linked to a catalogue product and post a Books invoice.
 * Idempotent: settle is guarded by the atomic status flip, and the
 * invoice is keyed by a deterministic number + source marker in
 * notes, so a retry never double-posts. Partial failures are
 * returned as plain notes for the redirect — never fake success.
 * (Mirrored in the other POS action file: "use server" modules
 * cannot share non-action exports.) */
interface PosLine {
  name: string; qty: number; price_paise: number; product_id?: string | null;
}
async function posStockAndBooks(
  supabase: Awaited<ReturnType<typeof createClient>>,
  org: { orgId: string; userId: string },
  input: {
    source: string; sourceId: string; customerName: string | null;
    items: PosLine[]; subtotalPaise: number; taxPaise: number;
    totalPaise: number; taxPercent: number; paymentMode: string;
    discountPaise?: number;
    customerEmail?: string | null; contactId?: string | null;
    accountId?: string | null; leadId?: string | null;
  }
): Promise<string[]> {
  const notes: string[] = [];
  // Aggregate quantities per product (id when known, else exact name).
  const wanted = new Map<string, { line: PosLine; qty: number }>();
  for (const line of input.items) {
    if (!line || !(Number(line.qty) > 0)) continue;
    const key = line.product_id ? `id:${line.product_id}` : `name:${line.name}`;
    const prev = wanted.get(key);
    if (prev) prev.qty += Number(line.qty);
    else wanted.set(key, { line, qty: Number(line.qty) });
  }
  const productIdByKey = new Map<string, string>();
  for (const [key, { line, qty }] of wanted) {
    let query = supabase.from("products")
      .select("id, name, stock_quantity, reorder_level")
      .eq("org_id", org.orgId);
    query = line.product_id
      ? query.eq("id", line.product_id)
      : query.eq("name", line.name);
    const { data: matches } = await query.limit(2)
      .then((r) => r, () => ({ data: null }));
    if (!matches?.length) {
      notes.push(`stock not changed for “${line.name}” (no matching inventory item)`);
      continue;
    }
    if (matches.length > 1) {
      notes.push(`stock not changed for “${line.name}” (more than one inventory item has that name)`);
      continue;
    }
    const product = matches[0];
    productIdByKey.set(key, product.id);
    const before = product.stock_quantity ?? 0;
    const after = Math.max(0, before - qty);
    // Optimistic guard: only deduct from the level we read.
    const { data: updated, error } = await supabase.from("products")
      .update({ stock_quantity: after })
      .eq("id", product.id).eq("org_id", org.orgId)
      .eq("stock_quantity", before)
      .select("id").maybeSingle()
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (error || !updated) {
      notes.push(`stock for “${line.name}” could not be updated — adjust it in Inventory`);
      continue;
    }
    if (before < qty)
      notes.push(`“${line.name}” stock was ${before}, now 0 (sold ${qty} — check inventory)`);
    const reorder = product.reorder_level ?? 5;
    if (before > reorder && after <= reorder) {
      await emitSafe(supabase, {
        orgId: org.orgId, eventType: "inventory.low_stock",
        aggregateType: "product", aggregateId: product.id,
        actorId: org.userId,
        idempotencyKey: `low-stock:${input.source}:${input.sourceId}:${product.id}`,
        payload: { name: product.name, stock_quantity: after, reorder_level: reorder },
      });
    }
  }
  // Books invoice, once per POS source record.
  const marker = `pos_source:${input.source}:${input.sourceId}`;
  const { data: existing } = await supabase.from("invoices").select("id, number")
    .eq("org_id", org.orgId).eq("notes", marker).limit(1).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing) {
    notes.push(`Books invoice ${existing.number} already posted`);
    return notes;
  }
  const paid = input.paymentMode !== "khata";
  const invoiceRow = {
    org_id: org.orgId, owner_id: org.userId,
    contact_id: input.contactId ?? null,
    account_id: input.accountId ?? null,
    customer_email: input.customerEmail ?? null,
    number: `POS-${input.sourceId.replace(/-/g, "").slice(0, 12).toUpperCase()}`,
    customer_name: input.customerName || "Walk-in",
    status: paid ? "paid" : "sent",
    subtotal_paise: input.subtotalPaise, tax_percent: input.taxPercent,
    tax_paise: input.taxPaise, total_paise: input.totalPaise,
    amount_paid_paise: paid ? input.totalPaise : 0,
    paid_at: paid ? new Date().toISOString() : null,
    due_date: paid ? null
      : new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
    notes: marker,
  };
  let invoiceResult = await supabase.from("invoices")
    .insert({ ...invoiceRow, lead_id: input.leadId ?? null })
    .select("id, number").single()
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (invoiceResult.error) {
    invoiceResult = await supabase.from("invoices").insert(invoiceRow)
      .select("id, number").single()
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  }
  const { data: invoice, error: invError } = invoiceResult;
  if (invError || !invoice) {
    notes.push("Books invoice could not be posted — add it in Books");
    return notes;
  }
  const lines = input.items
    .filter((l) => l && Number(l.qty) > 0)
    .map((l) => ({
      invoice_id: invoice.id,
      product_id: productIdByKey.get(
        l.product_id ? `id:${l.product_id}` : `name:${l.name}`) ?? l.product_id ?? null,
      description: String(l.name).slice(0, 200),
      qty: Math.round(Number(l.qty)),
      unit_price_paise: Math.max(0, Math.round(Number(l.price_paise) || 0)),
    }));
  if (lines.length) {
    const { error: linesError } = await supabase.from("invoice_items")
      .insert(lines).then((r) => r, () => ({ error: { message: "x" } }));
    if (linesError)
      notes.push(`Books invoice ${invoice.number} posted without line items`);
    else notes.push(`Books invoice ${invoice.number} posted${paid ? " (paid)" : " (khata, due in 7 days)"}`);
  }
  if ((input.discountPaise ?? 0) > 0)
    notes.push(`discount ₹${((input.discountPaise ?? 0) / 100).toLocaleString("en-IN")} applied on the invoice total`);
  return notes;
}

export async function settlePosOrder(formData: FormData) {
  const org = await ctx();
  const orderId = cleanText(formData.get("order_id"), 60);
  const mode = cleanText(formData.get("payment_mode"), 10);
  const split = Math.min(20, Math.max(1, Number(formData.get("split_count")) || 1));
  const rawDiscount = Math.round((Number(formData.get("discount_rupees")) || 0) * 100);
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
  // Clamp the discount to [0, subtotal]: a negative discount must
  // not inflate the bill, and an over-subtotal discount must not
  // be recorded (reports/Books would carry a discount larger
  // than the sale). Every downstream use reads this clamped value.
  const discount = Math.min(
    Math.max(0, rawDiscount),
    Math.max(0, Math.round(Number(order.subtotal_paise) || 0)));
  const settleCalc = posTax(
    (Array.isArray(order.items) ? order.items : []) as
      { name: string; qty: number; price_paise: number; gst_rate?: number | null }[],
    discount);
  const tax = settleCalc.taxPaise;
  const total = settleCalc.totalPaise;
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
  const mirrorRow = {
    org_id: org.orgId, customer_name: order.customer_name,
    items_json: order.items, total_paise: total, payment_mode: mode,
    table_name: order.table_name, discount_paise: discount, tax_paise: tax,
    bill_number: `BILL-${Date.now().toString().slice(-6)}`,
  };
  const orderRow = order as Record<string, unknown>;
  let mirrorResult = await supabase.from("pos_sales").insert({
    ...mirrorRow,
    contact_id: orderRow.contact_id ?? null,
    account_id: orderRow.account_id ?? null,
    lead_id: orderRow.lead_id ?? null,
    customer_email: orderRow.customer_email ?? null,
    customer_phone: orderRow.customer_phone ?? null,
  }).then((r) => r, () => ({ error: { message: "x" } }));
  if (mirrorResult.error) {
    mirrorResult = await supabase.from("pos_sales").insert(mirrorRow)
      .then((r) => r, () => ({ error: { message: "x" } }));
  }
  const { error: mirrorError } = mirrorResult;
  if (mirrorError) {
    const rolledBack = await supabase.from("pos_orders")
      .update({ status: order.status })
      .eq("id", orderId).eq("org_id", org.orgId).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    redirect(`/dashboard/pos?order=${orderId}&error=` +
      encodeURIComponent(writeFailure(rolledBack, "rollback")
        ? "Bill not settled: the sale could not be recorded, and the order could not be reopened — it still shows paid. Do not charge again; contact support / fix the order status."
        : "Bill not settled: the sale could not be recorded. The order is still open — try again."));
  }
  // Domain event via outbox (Phase 6): POS order settled.
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "pos.order_settled",
    aggregateType: "pos_order", aggregateId: orderId,
    actorId: org.userId, idempotencyKey: `pos-settled:${orderId}`,
    payload: { total_paise: total, payment_mode: mode, table_name: order.table_name },
  });
  const notes = await posStockAndBooks(supabase, org, {
    source: "pos_order", sourceId: orderId,
    customerName: order.customer_name,
    items: (Array.isArray(order.items) ? order.items : []) as PosLine[],
    subtotalPaise: Math.max(0, order.subtotal_paise - discount),
    taxPaise: tax, totalPaise: total, taxPercent: settleCalc.blendedRatePercent,
    paymentMode: mode, discountPaise: discount,
    customerEmail: (orderRow.customer_email as string) ?? null,
    contactId: (orderRow.contact_id as string) ?? null,
    accountId: (orderRow.account_id as string) ?? null,
    leadId: (orderRow.lead_id as string) ?? null,
  });
  if (order.table_id) {
    const tableResult = await supabase.from("pos_tables")
      .update({ status: "free" })
      .eq("id", order.table_id).eq("org_id", org.orgId).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (writeFailure(tableResult, "free table"))
      notes.push("the table still shows occupied; tap it to check");
  }
  revalidatePath("/dashboard/pos");
  revalidatePath("/dashboard/books");
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/pos?done=" + encodeURIComponent(
    `Bill settled ₹${(total / 100).toLocaleString("en-IN")}${split > 1 ? ` · ₹${(total / split / 100).toFixed(0)} × ${split} split` : ""} via ${mode}.` +
    (notes.length ? ` ${notes.join("; ")}.` : "")));
}
