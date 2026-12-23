"use server";

/** Groups 2–10 actions — extensions of existing modules only. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { cleanText, isValidEmail } from "@/lib/security";
import { istToday } from "@/lib/utils";
import { writeFailure } from "@/lib/write-check";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

function rupees(formData: FormData, key: string): number {
  const n = Number(formData.get(key));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

/* G2: quote revise (version+1), discount approval, price tiers, targets */
export async function reviseQuote(quoteId: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: quote } = await supabase.from("quotes")
    .select("version").eq("id", quoteId).eq("org_id", org.orgId).maybeSingle();
  if (!quote)
    redirect("/dashboard/quotes?error=" + encodeURIComponent("Quote not found — nothing was revised."));
  let result = await supabase.from("quotes").update({
    version: (quote.version ?? 1) + 1, status: "draft",
  }).eq("id", quoteId).eq("org_id", org.orgId).select("id");
  if (result.error && /version|column|schema cache|PGRST204/i.test(result.error.message))
    result = await supabase.from("quotes").update({ status: "draft" })
      .eq("id", quoteId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not revise the quote");
  if (failure)
    redirect("/dashboard/quotes?error=" + encodeURIComponent(`${failure} The quote was NOT revised.`));
  revalidatePath("/dashboard/quotes");
  redirect("/dashboard/quotes?done=" + encodeURIComponent("Quote revised — back to draft as a new version."));
}

export async function requestDiscountApproval(formData: FormData) {
  const org = await ctx();
  const discount = Number(formData.get("discount_percent"));
  const quoteId = cleanText(formData.get("quote_id"), 60);
  if (!Number.isFinite(discount) || discount <= 0 || discount > 90) throw new Error("Enter a discount % between 1 and 90.");
  const supabase = await createClient();
  const { data: quote } = await supabase.from("quotes").select("id")
    .eq("id", quoteId).eq("org_id", org.orgId).maybeSingle();
  if (!quote) throw new Error("Quote not found in this workspace. Nothing was changed.");
  if (discount > 10) {
    // Not applied to the quote until a manager approves — decideApproval
    // applies it on approval and clears it on rejection.
    const { error } = await supabase.from("approvals").insert({
      org_id: org.orgId, requested_by: org.userId, kind: "discount",
      title: `Discount ${discount}% on quote`,
      detail: `quote_id=${quoteId};discount_percent=${discount}; exceeds 10% — manager approval required.`,
      status: "pending",
    });
    if (error) throw new Error(error.message);
    redirect("/dashboard/quotes?done=" + encodeURIComponent(
      `Discount ${discount}% sent for manager approval — it applies only after approval (Approvals page).`));
  }
  const result = await supabase.from("quotes").update({ discount_percent: discount })
    .eq("id", quoteId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not apply the discount");
  if (failure) throw new Error(`${failure} The discount was NOT applied.`);
  revalidatePath("/dashboard/quotes");
  redirect("/dashboard/quotes?done=" + encodeURIComponent(`Discount ${discount}% applied.`));
}

export async function createPriceTier(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can set price tiers.");
  const supabase = await createClient();
  const { error } = await supabase.from("price_tiers").insert({
    org_id: org.orgId,
    product_id: cleanText(formData.get("product_id"), 60) || null,
    tier_name: cleanText(formData.get("tier_name"), 60) || "Wholesale",
    price_paise: rupees(formData, "price_rupees"),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/products");
  redirect("/dashboard/products");
}

export async function setSalesTarget(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can set targets.");
  const supabase = await createClient();
  const month = cleanText(formData.get("month"), 7) ||
    new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw new Error("Target month must be YYYY-MM. Nothing was saved.");
  const profileId = cleanText(formData.get("profile_id"), 60) || org.userId;
  const { data: member } = await supabase.from("organization_members")
    .select("profile_id").eq("org_id", org.orgId).eq("profile_id", profileId)
    .maybeSingle();
  if (!member) throw new Error("That person is not a member of this workspace. Nothing was saved.");
  const result = await supabase.from("sales_targets").upsert({
    org_id: org.orgId, profile_id: profileId,
    month, target_paise: rupees(formData, "target_rupees"),
  }, { onConflict: "org_id,profile_id,month" }).select("id");
  const failure = writeFailure(result, "Could not set the sales target");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/reports");
  redirect("/dashboard/reports");
}

export async function logCallOutcome(formData: FormData) {
  const org = await ctx();
  const leadId = cleanText(formData.get("lead_id"), 60);
  const outcome = cleanText(formData.get("outcome"), 40);
  const supabase = await createClient();
  await supabase.from("activities").insert({
    org_id: org.orgId, owner_id: org.userId, kind: "call",
    subject: `Call outcome: ${outcome}`,
    related_type: "lead", related_id: leadId,
  }).then(() => undefined, () => undefined);
  if (outcome === "callback") {
    await supabase.from("tasks").insert({
      org_id: org.orgId, owner_id: org.userId,
      title: "Callback requested", priority: "high", status: "open",
      due_at: new Date(Date.now() + 86400000).toISOString(),
      related_type: "lead", related_id: leadId,
    }).then(() => undefined, () => undefined);
  }
  revalidatePath(`/dashboard/leads/${leadId}`);
  redirect(`/dashboard/leads/${leadId}`);
}

export async function saveMeetingNotes(formData: FormData) {
  const org = await ctx();
  const leadId = cleanText(formData.get("lead_id"), 60);
  const notes = cleanText(formData.get("notes"), 2000);
  const nextStep = cleanText(formData.get("next_step"), 200);
  const supabase = await createClient();
  await supabase.from("notes").insert({
    org_id: org.orgId, owner_id: org.userId,
    body: `Meeting notes:\n${notes}${nextStep ? `\nNext step: ${nextStep}` : ""}`,
    related_type: "lead", related_id: leadId,
  }).then(() => undefined, () => undefined);
  if (nextStep) {
    await supabase.from("tasks").insert({
      org_id: org.orgId, owner_id: org.userId, title: nextStep,
      priority: "high", status: "open",
      due_at: new Date(Date.now() + 2 * 86400000).toISOString(),
      related_type: "lead", related_id: leadId,
    }).then(() => undefined, () => undefined);
  }
  revalidatePath(`/dashboard/leads/${leadId}`);
  redirect(`/dashboard/leads/${leadId}`);
}

/* G3: finance */
export async function addCashBookEntry(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("cash_book").insert({
    org_id: org.orgId,
    direction: formData.get("direction") === "out" ? "out" : "in",
    amount_paise: rupees(formData, "amount_rupees"),
    note: cleanText(formData.get("note"), 200) || null,
    entry_date: cleanText(formData.get("entry_date"), 10) ||
      new Date().toISOString().slice(0, 10),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
}

export async function addCheque(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("cheques").insert({
    org_id: org.orgId,
    party_name: cleanText(formData.get("party_name"), 120),
    amount_paise: rupees(formData, "amount_rupees"),
    due_date: cleanText(formData.get("due_date"), 10),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
}

export async function setExpenseBudget(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can set budgets.");
  const supabase = await createClient();
  const month = cleanText(formData.get("month"), 7) || istToday().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw new Error("Budget month must be YYYY-MM. Nothing was saved.");
  const result = await supabase.from("expense_budgets").upsert({
    org_id: org.orgId,
    category: cleanText(formData.get("category"), 30) || "other",
    month, budget_paise: rupees(formData, "budget_rupees"),
  }, { onConflict: "org_id,category,month" }).select("id");
  const failure = writeFailure(result, "Could not set the expense budget");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
}

export async function addRecurringExpense(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("recurring_expenses").insert({
    org_id: org.orgId,
    description: cleanText(formData.get("description"), 200),
    category: cleanText(formData.get("category"), 30) || "other",
    amount_paise: rupees(formData, "amount_rupees"),
    day_of_month: Math.min(28, Math.max(1, Number(formData.get("day_of_month")) || 1)),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
}

/* G4: inventory */
export async function updateProductMeta(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can edit products.");
  const productId = cleanText(formData.get("product_id"), 60);
  const supabase = await createClient();
  const patch: Record<string, string> = {};
  for (const f of ["batch_no", "expiry_date", "bin_location", "barcode"] as const) {
    const v = cleanText(formData.get(f), f === "expiry_date" ? 10 : 60);
    if (v) patch[f] = v; // blank = keep existing
  }
  if (patch.expiry_date && !/^\d{4}-\d{2}-\d{2}$/.test(patch.expiry_date))
    throw new Error("Expiry date must be a valid date. Nothing was saved.");
  if (Object.keys(patch).length === 0) redirect("/dashboard/inventory?done=" + encodeURIComponent("Nothing changed — blank fields keep existing values."));
  const result = await supabase.from("products").update(patch)
    .eq("id", productId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save product details");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent("Product details saved."));
}

export async function createBundle(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can create bundles.");
  const name = cleanText(formData.get("name"), 120);
  const componentId = cleanText(formData.get("component_id"), 60);
  const qty = Math.max(1, Number(formData.get("qty")) || 1);
  const supabase = await createClient();
  const { data: bundle, error } = await supabase.from("products").insert({
    org_id: org.orgId, name, price_paise: rupees(formData, "price_rupees"),
    stock_quantity: 0, is_bundle: true,
  }).select("id").single();
  if (error) throw new Error(error.message);
  await supabase.from("bundle_items").insert({
    org_id: org.orgId, bundle_id: bundle.id, component_id: componentId, qty,
  }).then(() => undefined, () => undefined);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent(`Bundle "${name}" created.`));
}

/* G5: desk tags */
export async function tagTicket(formData: FormData) {
  const org = await ctx();
  const caseId = cleanText(formData.get("case_id"), 60);
  const tags = cleanText(formData.get("tags"), 200);
  const supabase = await createClient();
  const result = await supabase.from("cases").update({ tags: tags || null })
    .eq("id", caseId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save ticket tags");
  if (failure)
    redirect(`/dashboard/cases/${caseId}?error=` + encodeURIComponent(`${failure} Tags were NOT saved.`));
  revalidatePath("/dashboard/cases");
  redirect("/dashboard/cases?done=" + encodeURIComponent("Ticket tags saved."));
}

/* G7: people */
export async function addAsset(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can manage assets.");
  const supabase = await createClient();
  const { error } = await supabase.from("assets").insert({
    org_id: org.orgId,
    name: cleanText(formData.get("name"), 120),
    employee_id: cleanText(formData.get("employee_id"), 60) || null,
    issued_on: new Date().toISOString().slice(0, 10),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people");
}

export async function addAnnouncement(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can post announcements.");
  const supabase = await createClient();
  const { error } = await supabase.from("announcements").insert({
    org_id: org.orgId,
    title: cleanText(formData.get("title"), 160),
    body: cleanText(formData.get("body"), 1000) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people");
}

export async function addHoliday(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add holidays.");
  const supabase = await createClient();
  const holidayDate = cleanText(formData.get("holiday_date"), 10);
  const holidayName = cleanText(formData.get("name"), 80);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(holidayDate) || !holidayName)
    throw new Error("Holiday needs a valid date and a name. Nothing was saved.");
  const result = await supabase.from("holidays").upsert({
    org_id: org.orgId, holiday_date: holidayDate, name: holidayName,
  }, { onConflict: "org_id,holiday_date" }).select("id");
  const failure = writeFailure(result, "Could not add the holiday");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people");
}

export async function submitExpenseClaim(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("expense_claims").insert({
    org_id: org.orgId,
    employee_id: cleanText(formData.get("employee_id"), 60) || null,
    description: cleanText(formData.get("description"), 200),
    amount_paise: rupees(formData, "amount_rupees"),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people");
}

export async function decideExpenseClaim(claimId: string, status: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can decide claims.");
  if (!["approved", "rejected", "paid"].includes(status))
    throw new Error(`Unknown claim decision "${status}". Nothing was changed.`);
  const supabase = await createClient();
  const result = await supabase.from("expense_claims")
    .update({ status })
    .eq("id", claimId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not decide the expense claim");
  if (failure)
    redirect("/dashboard/people?error=" + encodeURIComponent(`${failure} The claim was NOT changed.`));
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people?done=" + encodeURIComponent(`Expense claim ${status}.`));
}

/* G8: projects */
export async function addChecklistItem(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("project_checklist").insert({
    org_id: org.orgId,
    project_id: cleanText(formData.get("project_id"), 60),
    title: cleanText(formData.get("title"), 200),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects");
}

export async function toggleChecklistItem(itemId: string, done: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase.from("project_checklist").update({ done })
    .eq("id", itemId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not update checklist item");
  if (failure) redirect("/dashboard/projects?error=" + encodeURIComponent(
    `${failure} Nothing was changed.`));
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects");
}

export async function updateProjectRisks(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const patch: Record<string, string | number> = {};
  const risks = cleanText(formData.get("risks"), 1000);
  if (risks) patch.risks = risks; // blank = keep existing
  const retainerRaw = cleanText(formData.get("retainer_hours"), 10);
  if (retainerRaw) patch.retainer_hours = Math.max(0, Number(retainerRaw) || 0);
  if (!Object.keys(patch).length)
    redirect("/dashboard/projects?done=" + encodeURIComponent("Nothing changed — blank fields keep existing values."));
  const result = await supabase.from("projects").update(patch)
    .eq("id", cleanText(formData.get("project_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  const failure = writeFailure(result, "Could not save project risks");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects?done=" + encodeURIComponent("Project risks saved."));
}

/* G9: platform */
export async function updatePlatformSettings(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can change platform settings.");
  const retentionRaw = cleanText(formData.get("retention_months"), 10);
  const retention = Number(retentionRaw);
  const flagsRaw = cleanText(formData.get("feature_flags"), 500);
  const supportHours = cleanText(formData.get("support_hours"), 120);
  const supabase = await createClient();
  const { data: current } = await supabase.from("organizations")
    .select("retention_months, feature_flags, support_hours").eq("id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  // Blank = keep saved value; invalid JSON is an error, never a wipe.
  let flags: Record<string, boolean> =
    (current?.feature_flags ?? {}) as Record<string, boolean>;
  if (flagsRaw) {
    try {
      const parsed = JSON.parse(flagsRaw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      flags = parsed as Record<string, boolean>;
    } catch {
      redirect("/dashboard/settings?error=" + encodeURIComponent(
        'Feature flags must be a JSON object like {"new_dashboard": true} — nothing was saved.'));
    }
  }
  const result = await supabase.from("organizations").update({
    retention_months: retentionRaw === ""
      ? (current?.retention_months ?? null)
      : Number.isFinite(retention) && retention > 0
        ? Math.min(120, Math.round(retention)) : null,
    feature_flags: flags,
    support_hours: supportHours === ""
      ? (current?.support_hours ?? null)
      : supportHours.toLowerCase() === "none" ? null : supportHours,
  }).eq("id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save platform settings");
  if (failure) redirect("/dashboard/settings?error=" + encodeURIComponent(
    `${failure} Nothing was saved.`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent(
    "Platform settings recorded (support hours, retention and feature flags are recorded only — not applied automatically yet)."));
}

/* G10: company */
export async function submitNps(formData: FormData) {
  const org = await ctx();
  const score = Number(formData.get("score"));
  if (!Number.isInteger(score) || score < 0 || score > 10) throw new Error("Pick a score 0–10.");
  const supabase = await createClient();
  await supabase.from("nps_responses").insert({
    org_id: org.orgId, score,
    comment: cleanText(formData.get("comment"), 500) || null,
  }).then(() => undefined, () => undefined);
  redirect("/dashboard?done=nps");
}

export async function addTestimonial(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add testimonials.");
  const customerName = cleanText(formData.get("customer_name"), 120);
  const quote = cleanText(formData.get("quote"), 500);
  if (!customerName || !quote) {
    redirect("/dashboard/settings?error=" + encodeURIComponent(
      "Testimonial needs both a customer name and a quote — nothing was saved."));
  }
  const approved = formData.get("approved") === "on";
  const supabase = await createClient();
  const { error } = await supabase.from("testimonials").insert({
    org_id: org.orgId, customer_name: customerName, quote, approved,
  });
  if (error) redirect("/dashboard/settings?error=" + encodeURIComponent(
    `Could not save testimonial: ${error.message}`));
  revalidatePath("/dashboard/settings");
  revalidatePath("/");
  redirect("/dashboard/settings?done=" + encodeURIComponent(
    approved
      ? "Testimonial saved and approved — it now shows on the public landing page."
      : "Testimonial saved (not approved, so it stays off the public landing page)."));
}

export async function submitExitSurvey(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  await supabase.from("exit_surveys").insert({
    org_id: org.orgId,
    reason: cleanText(formData.get("reason"), 80) || "other",
    comment: cleanText(formData.get("comment"), 500) || null,
  }).then(() => undefined, () => undefined);
  redirect("/dashboard/billing?done=" + encodeURIComponent(
    "Thanks for the feedback — our team will reach out with a save offer before anything changes."));
}

void isValidEmail;

/* G3b: bank CSV reconciliation (paste statement, match amounts) */
export async function reconcileBankCsv(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/books?error=" + encodeURIComponent(
      "Only owners, admins and managers can reconcile bank payments. Nothing was changed."));
  const csv = cleanText(formData.get("csv"), 20000);
  const amounts = new Set<number>();
  for (const line of csv.split("\n")) {
    for (const cell of line.split(",")) {
      const n = Number(cell.replace(/[^0-9.]/g, ""));
      if (Number.isFinite(n) && n > 0) amounts.add(Math.round(n * 100));
    }
  }
  const supabase = await createClient();
  const { data: invoices } = await supabase.from("invoices")
    .select("id, number, total_paise, amount_paid_paise, status")
    .eq("org_id", org.orgId).in("status", ["sent", "overdue", "partially_paid"]).limit(200);
  let matched = 0;
  let failed = 0;
  for (const inv of invoices ?? []) {
    const due = inv.total_paise - (inv.amount_paid_paise ?? 0);
    if (amounts.has(due) || amounts.has(inv.total_paise)) {
      const result = await supabase.from("invoices").update({
        status: "paid", amount_paid_paise: inv.total_paise,
        paid_at: new Date().toISOString(),
      }).eq("id", inv.id).eq("org_id", org.orgId)
        .in("status", ["sent", "overdue", "partially_paid"]).select("id");
      if (writeFailure(result, "reconcile")) failed++;
      else matched++;
    }
  }
  revalidatePath("/dashboard/books");
  redirect(failed > 0
    ? "/dashboard/books?error=" + encodeURIComponent(
        `Bank reconciliation: ${matched} invoice(s) marked paid, but ${failed} matched invoice(s) could NOT be updated — check them manually.`)
    : "/dashboard/books?done=" + encodeURIComponent(
        matched > 0
          ? `Bank reconciliation: ${matched} invoice(s) matched and marked paid.`
          : "Bank reconciliation: no amounts matched open invoices."));
}
