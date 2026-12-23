"use server";

/**
 * Phases 6-10 actions — attachments, payments, deal items,
 * assignment rules, custom roles, approvals, portal, branding,
 * referrals. Member client + RLS throughout; portal token plaintext
 * is shown once (hash stored), same pattern as API keys/invites.
 */

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { writeFailure as writeError } from "@/lib/write-check";
import { cleanText, isValidEmail } from "@/lib/security";
import { emitSafe } from "@/lib/integration/emit";
import { uploadCheck } from "@/lib/hardening";
import { isOrgMember } from "@/lib/crm-permissions";
import { applyApprovalSource } from "@/lib/approvals-core";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

/** Redirect back with an honest banner (?done green / ?error red). */
function back(path: string, kind: "done" | "error", message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(message)}`);
}


function rupeesToPaise(v: FormDataEntryValue | null): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(Math.min(n, 100_000_000) * 100) : 0;
}

/* ---------- Phase 6: record attachments ---------- */

export async function uploadRecordFile(formData: FormData) {
  const org = await ctx();
  const relatedType = cleanText(formData.get("related_type"), 20);
  const relatedId = cleanText(formData.get("related_id"), 60);
  const back = cleanText(formData.get("back"), 120);
  const file = formData.get("file");
  if (!(file instanceof File)) throw new Error("Choose a file to upload.");
  // Phase 7: extension allowlist + canonical content type. HTML/SVG/
  // script uploads are refused so a signed URL can never serve active
  // content from the storage origin (stored XSS).
  const check = uploadCheck({ name: file.name, size: file.size });
  if (!check.ok) throw new Error(check.error);
  if (!["lead", "contact", "account", "deal", "invoice", "case", "project"].includes(relatedType)) {
    throw new Error("Invalid record type.");
  }
  const safeName = file.name.replace(/[^\w.\- ]+/g, "_").slice(0, 120);
  const path = `${org.orgId}/${relatedType}/${relatedId}/${Date.now()}-${safeName}`;
  const supabase = await createClient();
  const { error: uploadError } = await supabase.storage
    .from("org-files")
    .upload(path, file, { contentType: check.contentType });
  if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`);
  const { error } = await supabase.from("record_files").insert({
    org_id: org.orgId,
    related_type: relatedType,
    related_id: relatedId,
    file_name: safeName,
    storage_path: path,
    size_bytes: file.size,
    uploaded_by: org.userId,
  });
  if (error) throw new Error(error.message);
  revalidatePath(back || "/dashboard");
  redirect(back || "/dashboard");
}

export async function deleteRecordFile(id: string, backPath: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can delete files.");
  const supabase = await createClient();
  const { data: row } = await supabase.from("record_files")
    .select("storage_path").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!row) throw new Error("File not found in this workspace. Nothing was deleted.");
  // Row first (checked): deleting storage first would strand a row
  // pointing at a missing file when the row delete is RLS-blocked.
  const result = await supabase.from("record_files").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete the file");
  if (failure) throw new Error(`${failure} The file was NOT deleted.`);
  const { error: storageError } = await supabase.storage
    .from("org-files").remove([row.storage_path]);
  if (storageError)
    throw new Error("The file record was deleted, but the stored file could not be removed from storage — it is no longer listed in the app.");
  revalidatePath(backPath.startsWith("/dashboard") ? backPath : "/dashboard");
}

/* ---------- Phase 7: invoice payments ---------- */

export async function recordInvoicePayment(formData: FormData) {
  const org = await ctx();
  const invoiceId = cleanText(formData.get("invoice_id"), 60);
  const amount = rupeesToPaise(formData.get("amount_rupees"));
  const method = cleanText(formData.get("method"), 20) || "upi";
  if (amount <= 0) throw new Error("Payment amount must be more than ₹0.");
  if (!["upi", "bank", "cash", "card", "razorpay", "other"].includes(method)) {
    throw new Error("Invalid payment method.");
  }
  const supabase = await createClient();
  const { data: invoice } = await supabase.from("invoices")
    .select("id, total_paise, status").eq("id", invoiceId).eq("org_id", org.orgId).maybeSingle();
  if (!invoice) throw new Error("Invoice not found.");
  const { error } = await supabase.from("invoice_payments").insert({
    org_id: org.orgId,
    invoice_id: invoiceId,
    amount_paise: amount,
    method,
    reference: cleanText(formData.get("reference"), 80) || null,
    paid_on: cleanText(formData.get("paid_on"), 10) || new Date().toISOString().slice(0, 10),
  });
  if (error) throw new Error(error.message);
  const { data: payments } = await supabase.from("invoice_payments")
    .select("amount_paise").eq("invoice_id", invoiceId).eq("org_id", org.orgId);
  const paid = (payments ?? []).reduce((s, p) => s + p.amount_paise, 0);
  const status = paid >= invoice.total_paise ? "paid" : "partially_paid";
  const updated = await supabase.from("invoices").update({
    status,
    amount_paid_paise: Math.min(paid, invoice.total_paise),
    paid_at: status === "paid" ? new Date().toISOString() : null,
    // A payment link created for the old balance would over-collect after a
    // part-payment; clear it so the next link is for the amount still due.
    ...(status === "partially_paid" ? { payment_link_id: null, payment_link_url: null } : {}),
  }).eq("id", invoiceId).eq("org_id", org.orgId).select("id");
  const updateFailure = writeError(updated, "Could not update the invoice balance");
  if (updateFailure)
    throw new Error(`${updateFailure} The payment row was recorded, but the invoice balance/status was NOT updated — do not record the payment again; fix the invoice status manually.` +
      (status === "partially_paid"
        ? " If this mentions a status check constraint, run migration 20261223210000_p0_finance_portal.sql in Supabase (it allows partially_paid), then set the invoice status to partially_paid."
        : ""));
  // Domain events via outbox (Phase 6): payment + paid transition.
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "invoice.payment_recorded",
    aggregateType: "invoice", aggregateId: invoiceId,
    actorId: org.userId,
    payload: { amount_paise: amount, method, status },
  });
  if (status === "paid") {
    await emitSafe(supabase, {
      orgId: org.orgId, eventType: "invoice.paid",
      aggregateType: "invoice", aggregateId: invoiceId,
      actorId: org.userId, idempotencyKey: `invoice-paid:${invoiceId}`,
      payload: { total_paise: invoice.total_paise },
    });
  }
  revalidatePath(`/dashboard/books/${invoiceId}`);
  revalidatePath("/dashboard/books");
  redirect(`/dashboard/books/${invoiceId}`);
}

/* ---------- Phase 7: deal line items ---------- */

export async function addDealItem(formData: FormData) {
  const org = await ctx();
  const dealId = cleanText(formData.get("deal_id"), 60);
  const name = cleanText(formData.get("name"), 160);
  const qty = Math.min(100000, Math.max(0.01, Number(formData.get("qty")) || 1));
  const unitPrice = rupeesToPaise(formData.get("unit_price_rupees"));
  if (!name) throw new Error("Item name is required.");
  const supabase = await createClient();
  const { error } = await supabase.from("deal_items").insert({
    org_id: org.orgId, deal_id: dealId, name, qty, unit_price_paise: unitPrice,
  });
  if (error) throw new Error(error.message);
  await syncDealAmount(org.orgId, dealId);
  revalidatePath(`/dashboard/deals/${dealId}`);
  redirect(`/dashboard/deals/${dealId}`);
}

export async function deleteDealItem(id: string, dealId: string) {
  const org = await ctx();
  if (org.role === "viewer") throw new Error("Viewers cannot change deal items. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("deal_items").delete()
    .eq("id", id).eq("org_id", org.orgId).eq("deal_id", dealId).select("id");
  const failure = writeError(result, "Could not delete the deal item");
  if (failure) throw new Error(`${failure} The item was NOT deleted.`);
  const syncFailure = await syncDealAmount(org.orgId, dealId);
  if (syncFailure)
    throw new Error("The item was deleted, but the deal amount could not be recalculated — edit the deal amount manually.");
  revalidatePath(`/dashboard/deals/${dealId}`);
}

async function syncDealAmount(orgId: string, dealId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data: items, error } = await supabase.from("deal_items")
    .select("qty, unit_price_paise").eq("deal_id", dealId).eq("org_id", orgId);
  if (error || !items) return "could not read deal items";
  // Removing the last item zeroes the amount instead of leaving a stale total.
  const total = items.reduce((s, i) => s + Math.round(Number(i.qty) * i.unit_price_paise), 0);
  const result = await supabase.from("deals").update({ amount_paise: total })
    .eq("id", dealId).eq("org_id", orgId).select("id");
  return writeError(result, "Could not update the deal amount");
}

/* ---------- Phase 7: assignment rules ---------- */

export async function createAssignmentRule(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/settings", "error", "Only owners, admins and managers can set assignment rules. Nothing was changed.");
  const source = cleanText(formData.get("source"), 40) || "any";
  if (!["any", "website", "referral", "social", "advertisement", "event", "cold_call", "other", "api", "whatsapp"].includes(source))
    back("/dashboard/settings", "error", "Unknown lead source for the assignment rule. Nothing was changed.");
  const assigneeId = cleanText(formData.get("assignee_id"), 60);
  const territory = cleanText(formData.get("territory"), 80) || null;
  const minScoreRaw = cleanText(formData.get("min_score"), 10);
  const minScore = minScoreRaw === "" ? null : Math.trunc(Number(minScoreRaw));
  if (minScore !== null && (!Number.isFinite(minScore) || minScore < 0 || minScore > 100))
    back("/dashboard/settings", "error", "Minimum score must be between 0 and 100. Nothing was changed.");
  const supabase = await createClient();
  if (!(await isOrgMember(supabase, org.orgId, assigneeId)))
    back("/dashboard/settings", "error", "That teammate is not in this workspace. Nothing was changed.");
  let { error } = await supabase.from("assignment_rules").insert({
    org_id: org.orgId, source, assignee_id: assigneeId,
    territory, min_score: minScore,
  });
  if (error && (territory || minScore !== null)) {
    // territory/min_score arrive with 20261223230000 — say so
    // instead of silently dropping the criteria.
    back("/dashboard/settings", "error",
      `Territory / minimum-score rules need migration 20261223230000_crm_depth_phase2.sql first (${error.message}). The rule was NOT saved.`);
  }
  if (error) back("/dashboard/settings", "error", `Could not save the rule: ${error.message} Nothing was changed.`);
  revalidatePath("/dashboard/settings");
  back("/dashboard/settings", "done", "Assignment rule added.");
}

export async function deleteAssignmentRule(id: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can change assignment rules.");
  const supabase = await createClient();
  const result = await supabase.from("assignment_rules").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete the assignment rule");
  if (failure) throw new Error(`${failure} The rule was NOT deleted.`);
  revalidatePath("/dashboard/settings");
}

/* ---------- Phase 8: custom roles ---------- */

const APPS = ["crm", "books", "inventory", "desk", "projects", "people", "marketing", "analytics"];

export async function createCustomRole(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can create roles.");
  const name = cleanText(formData.get("name"), 60);
  if (!name) throw new Error("Role name is required.");
  const permissions: Record<string, string> = {};
  for (const app of APPS) {
    const v = cleanText(formData.get(`perm_${app}`), 10);
    permissions[app] = ["none", "view", "edit"].includes(v) ? v : "view";
  }
  const supabase = await createClient();
  const { error } = await supabase.from("custom_roles").insert({
    org_id: org.orgId, name, permissions,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", `Custom role "${name}" created.`);
}

export async function assignCustomRole(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can assign roles.");
  const memberId = cleanText(formData.get("member_id"), 60);
  const customRoleId = cleanText(formData.get("custom_role_id"), 60) || null;
  const supabase = await createClient();
  const result = await supabase.from("organization_members")
    .update({ custom_role_id: customRoleId })
    .eq("id", memberId).eq("org_id", org.orgId)
    .select("id");
  const failure = writeError(result, "Could not assign custom role");
  if (failure) back("/dashboard/team", "error", `${failure} The role was NOT assigned.`);
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", customRoleId ? "Custom role assigned." : "Custom role removed — standard role only.");
}

/* ---------- Phase 8: approvals ---------- */

export async function requestApproval(formData: FormData) {
  const org = await ctx();
  const kind = cleanText(formData.get("kind"), 20) || "other";
  const title = cleanText(formData.get("title"), 160);
  if (!title) throw new Error("Approval title is required.");
  if (!["discount", "expense", "leave", "other"].includes(kind)) throw new Error("Invalid kind.");
  const amount = rupeesToPaise(formData.get("amount_rupees"));
  const approverId = cleanText(formData.get("approver_id"), 60) || null;
  const supabase = await createClient();
  if (approverId) {
    const { data: approver } = await supabase.from("organization_members")
      .select("profile_id, role").eq("org_id", org.orgId)
      .eq("profile_id", approverId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!approver || !["owner", "admin", "manager"].includes(approver.role))
      throw new Error("Approver must be an owner, admin or manager here. Request was NOT sent.");
    if (approverId === org.userId)
      throw new Error("You cannot assign yourself as approver. Request was NOT sent.");
  }
  const baseApproval = {
    org_id: org.orgId, kind, title,
    detail: cleanText(formData.get("detail"), 500) || null,
    amount_paise: amount > 0 ? amount : null,
    requested_by: org.userId,
  };
  let { data, error } = await supabase.from("approvals")
    .insert({ ...baseApproval, approver_id: approverId })
    .select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (error && /approver_id|column|schema cache|pre-migration/i.test(error.message))
    ({ data, error } = await supabase.from("approvals")
      .insert(baseApproval).select("id").single());
  if (error || !data) throw new Error(error?.message ?? "Could not send approval request.");
  // Notify the assigned approver, else every manager.
  const { data: managers } = approverId
    ? { data: [{ profile_id: approverId }] }
    : await supabase.from("organization_members").select("profile_id")
        .eq("org_id", org.orgId).in("role", ["owner", "admin", "manager"])
        .neq("profile_id", org.userId).limit(20)
        .then((r) => r, () => ({ data: null }));
  if (managers?.length)
    await supabase.from("notifications").insert(managers.map((m) => ({
      org_id: org.orgId, profile_id: m.profile_id,
      title: "Approval requested", body: title, link: "/dashboard/approvals",
    }))).then(() => undefined, () => undefined);
  revalidatePath("/dashboard/approvals");
  redirect(`/dashboard/approvals?done=${encodeURIComponent("Approval request sent.")}&highlight=${data.id}&created=1`);
}

export async function decideApproval(id: string, decision: "approved" | "rejected", formData?: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/approvals", "error",
      "Only owners, admins and managers can decide approvals. Nothing was changed.");
  const supabase = await createClient();
  const { data: approval, error: loadError } = await supabase.from("approvals")
    .select("*").eq("id", id).eq("org_id", org.orgId).eq("status", "pending")
    .maybeSingle();
  if (loadError)
    back("/dashboard/approvals", "error",
      `Could not load the approval: ${loadError.message} Nothing was changed.`);
  if (!approval)
    back("/dashboard/approvals", "error",
      "That approval is no longer pending (already decided, or not in this workspace). Nothing was changed again.");
  // Segregation of duties (MASTER_AUDIT §2.6): nobody approves their
  // own request. Rejecting your own request stays allowed (that is
  // withdrawing it, not approving it).
  if (decision === "approved" && approval!.requested_by === org.userId)
    back("/dashboard/approvals", "error",
      "You cannot approve your own request — another owner, admin or manager must decide it. Nothing was changed.");
  // Assigned approver (Phase 3-B): only they (or an owner) decide.
  const assignedApprover = (approval as { approver_id?: string | null }).approver_id;
  if (assignedApprover && assignedApprover !== org.userId && org.role !== "owner")
    back("/dashboard/approvals", "error",
      "This approval is assigned to another manager — they (or the workspace owner) must decide it. Nothing was changed.");
  const decisionNote = formData
    ? cleanText(formData.get("decision_note"), 500) || null : null;
  // Claim it first (conditional on still-pending) so two managers
  // cannot both apply the side effects.
  let claimed = await supabase.from("approvals")
    .update({ status: decision, decided_by: org.userId, decided_at: new Date().toISOString(), decision_note: decisionNote })
    .eq("id", id).eq("org_id", org.orgId).eq("status", "pending")
    .select("id")
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (claimed.error && /decision_note|column|schema cache|pre-migration/i.test(claimed.error.message))
    claimed = await supabase.from("approvals")
      .update({ status: decision, decided_by: org.userId, decided_at: new Date().toISOString() })
      .eq("id", id).eq("org_id", org.orgId).eq("status", "pending")
      .select("id");
  const claimFailure = writeError(claimed, "Could not record the decision");
  if (claimFailure)
    back("/dashboard/approvals", "error", `${claimFailure} The approval was NOT decided.`);

  const sideEffects: string[] = [];
  let sideFailure: string | null = null;
  // One-engine source records (leave/claim/timesheet/change):
  // deciding here applies the source; failure reverts below.
  const sourceType = (approval as { source_type?: string | null }).source_type;
  const sourceId = (approval as { source_id?: string | null }).source_id;
  if (sourceType && sourceId) {
    const applied = await applyApprovalSource(supabase, {
      orgId: org.orgId, sourceType, sourceId, decision,
    });
    if ("error" in applied) sideFailure = applied.error;
    else {
      sideEffects.push(applied.note);
      revalidatePath("/dashboard/people");
      revalidatePath("/dashboard/projects");
    }
  }
  // Approved expense posts straight into Books — one engine, no re-entry.
  if (!sideFailure && decision === "approved" && approval!.kind === "expense" && approval!.amount_paise) {
    const posted = await supabase.from("expenses").insert({
      org_id: org.orgId,
      owner_id: approval!.requested_by,
      category: "other",
      description: approval!.title,
      amount_paise: approval!.amount_paise,
    }).select("id");
    sideFailure = writeError(posted, "Could not post the approved expense to Books");
    if (!sideFailure) {
      sideEffects.push("expense posted to Books");
      revalidatePath("/dashboard/books");
    }
  }
  if (!sideFailure && approval!.kind === "discount" && approval!.detail) {
    const quoteId = /quote_id=([0-9a-f-]{36})/i.exec(approval!.detail)?.[1];
    const percent = Number(/discount_percent=([0-9.]+)/.exec(approval!.detail)?.[1]);
    if (quoteId && Number.isFinite(percent)) {
      const applied = await supabase.from("quotes")
        .update({ discount_percent: decision === "approved" ? percent : 0 })
        .eq("id", quoteId).eq("org_id", org.orgId)
        .select("id");
      sideFailure = writeError(applied,
        decision === "approved" ? "Could not apply the discount to the quote" : "Could not clear the quote discount");
      if (!sideFailure) {
        sideEffects.push(decision === "approved" ? `${percent}% discount applied to the quote` : "quote discount cleared");
        revalidatePath("/dashboard/quotes");
        revalidatePath(`/dashboard/quotes/${quoteId}`);
      }
    }
  }
  if (sideFailure) {
    // Put it back to pending so the decision can be retried instead of
    // half-applying silently; if even that fails, say exactly that.
    const reverted = await supabase.from("approvals")
      .update({ status: "pending", decided_by: null, decided_at: null })
      .eq("id", id).eq("org_id", org.orgId).eq("status", decision)
      .select("id");
    const revertFailure = writeError(reverted, "revert");
    revalidatePath("/dashboard/approvals");
    back("/dashboard/approvals", "error",
      `${sideFailure}.` + (revertFailure
        ? ` The approval is still marked ${decision} — apply the change manually; do not decide it again.`
        : " The approval is back to pending, so you can retry the decision."));
  }
  // Resume any automation parked behind this approval (Phase 3):
  // approved runs the remaining steps, rejected cancels them.
  // If the service client is unavailable (SUPABASE_SECRET_KEY not
  // set) the parked steps do NOT resume — say so plainly instead
  // of a bare "Approval approved." Do not resume with the user
  // client: parked rows are claimed before executing, so steps
  // RLS blocks would be marked done and lost; pending is honest
  // and recoverable, half-run is not.
  try {
    const { createServiceClient } = await import("@/lib/supabase/server");
    const svc = await createServiceClient().catch(() => null);
    if (svc) {
      const { resumeWorkflowApproval } = await import("@/lib/workflows");
      const resumed = await resumeWorkflowApproval(svc, org.orgId, id);
      if (resumed.resumed) sideEffects.push(
        decision === "approved"
          ? `automation resumed (${resumed.results.join("; ")})`
          : "parked automation cancelled");
    } else {
      // Only warn when automation is actually parked behind this
      // approval (org members can read delayed runs); a read
      // failure means unknown, so warn then too.
      const { data: parked, error: parkedError } = await supabase
        .from("workflow_delayed_runs").select("actions")
        .eq("org_id", org.orgId).eq("status", "pending").limit(200)
        .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
      const mine = ((parked ?? []) as { actions?: unknown }[]).some((run) =>
        Array.isArray(run.actions) && run.actions.some((a) => {
          const action = a as { type?: string; approval_id?: string };
          return action.type === "approval_gate" &&
            String(action.approval_id ?? "") === id;
        }));
      if (mine || parkedError) sideEffects.push(
        "automation resume PENDING — the service client is unavailable " +
        "(SUPABASE_SECRET_KEY is not set in Vercel), so the parked steps " +
        "have not run. Set SUPABASE_SECRET_KEY in Vercel and redeploy, " +
        "then check Automation runs: the parked run stays pending until " +
        "resume is triggered (deciding this approval again will not do it)");
    }
  } catch { sideEffects.push("automation resume could not run — check Automation runs"); }
  if (approval!.requested_by && approval!.requested_by !== org.userId)
    await supabase.from("notifications").insert({
      org_id: org.orgId, profile_id: approval!.requested_by,
      title: `Approval ${decision}: ${approval!.title}`,
      body: decisionNote, link: "/dashboard/approvals",
    }).then(() => undefined, () => undefined);
  revalidatePath("/dashboard/approvals");
  back("/dashboard/approvals", "done",
    `Approval ${decision}.` + (sideEffects.length ? ` (${sideEffects.join("; ")}.)` : ""));
}

/* ---------- Phase 9: customer portal + branding + referral ---------- */

export async function createPortalLink(formData: FormData) {
  const org = await ctx();
  const email = cleanText(formData.get("email"), 254).toLowerCase();
  if (!isValidEmail(email)) throw new Error("Enter a valid customer email.");
  const plain = crypto.randomBytes(24).toString("hex");
  const hash = crypto.createHash("sha256").update(plain).digest("hex");
  const supabase = await createClient();
  const { error } = await supabase.from("portal_tokens").insert({
    org_id: org.orgId, email, token_hash: hash,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/settings");
  redirect(`/dashboard/settings?portal_token=${encodeURIComponent(plain)}&portal_email=${encodeURIComponent(email)}`);
}

export async function updateBranding(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can change branding.");
  const brandColor = cleanText(formData.get("brand_color"), 9);
  const logoUrl = cleanText(formData.get("logo_url"), 500);
  const currency = cleanText(formData.get("currency"), 3).toUpperCase();
  if (brandColor && !/^#[0-9a-fA-F]{6}$/.test(brandColor))
    throw new Error("Brand colour must be a hex colour like #176b3a. Nothing was saved.");
  if (logoUrl && !logoUrl.startsWith("https://"))
    throw new Error("Logo URL must start with https://. Nothing was saved.");
  if (currency && !["INR", "USD", "AED", "SGD", "GBP", "EUR"].includes(currency))
    throw new Error(`Unsupported currency "${currency}". Nothing was saved.`);
  const supabase = await createClient();
  const result = await supabase.from("organizations").update({
    brand_color: brandColor || null,
    logo_url: logoUrl || null,
    custom_brand_name: cleanText(formData.get("custom_brand_name"), 60) || null,
    currency: currency || "INR",
  }).eq("id", org.orgId).select("id");
  const failure = writeError(result, "Could not save branding");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings");
}

export async function ensureReferralCode() {
  const org = await ctx();
  const supabase = await createClient();
  const { data: row } = await supabase.from("organizations")
    .select("referral_code").eq("id", org.orgId).maybeSingle();
  if (!row)
    redirect("/dashboard/billing?error=" + encodeURIComponent("Workspace not found — no referral code was created."));
  if (!row.referral_code) {
    const code = `YB-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const result = await supabase.from("organizations")
      .update({ referral_code: code }).eq("id", org.orgId)
      .is("referral_code", null).select("id");
    if (writeError(result, "referral")) {
      // Lost a race (code now set) is fine; still missing is not.
      const { data: again } = await supabase.from("organizations")
        .select("referral_code").eq("id", org.orgId).maybeSingle();
      if (!again?.referral_code)
        redirect("/dashboard/billing?error=" + encodeURIComponent(
          "Your referral code could not be created — refresh and try again."));
    }
  }
  revalidatePath("/dashboard/billing");
  redirect("/dashboard/billing");
}
