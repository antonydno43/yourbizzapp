"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete, inviteRoleError } from "@/lib/org";
import { writeFailure as writeError } from "@/lib/write-check";
import { scoreLead, winProbability } from "@/lib/ai-engine";
import { afterMutation } from "@/lib/workflows";
import { sendWhatsApp, normalizePhone, isWhatsAppConfigured } from "@/lib/whatsapp";
import { sendEmail, emailShell, isEmailConfigured } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { generateInviteToken, hashInviteToken } from "@/lib/invite-token";
import { logAudit } from "@/lib/audit";
import { planById } from "@/lib/plans";
import { checkRecordLimit } from "@/lib/plan-limits";
import { escapeHtml, isValidEmail } from "@/lib/security";
import { isDoNotContact, DO_NOT_CONTACT_ERROR } from "@/lib/do-not-contact";
import { createTicketCore, updateTicketStatusCore } from "@/lib/desk-ticket";
import {
  preserveLeadHistoryOnConversion, resolveCustomerLink,
} from "@/lib/crm-lifecycle";
import { emitSafe } from "@/lib/integration/emit";
import {
  createdIdempotencyKey, dealStageEventType,
} from "@/lib/integration/events-core";
import { lockedFields, lockedFieldViolation } from "@/lib/crm-depth";
import {
  loadFieldAccess, loadScoringWeights, refreshLeadScore,
} from "@/lib/crm-permissions";
import { pickAssignee } from "@/lib/assignment";
import { appointmentEnd, findAppointmentConflicts } from "@/lib/service-work";

/**
 * Field-level permissions guard for core CRM updates: a hidden or
 * readonly field may be resubmitted unchanged (forms still render
 * it) but never changed or cleared by that role.
 */
/** Engagement just landed on a lead — refresh its stored score so
 *  lists/detail never show a stale number (audit R6). */
async function refreshScoreIfLead(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  relatedType: string | null,
  relatedId: string | null
): Promise<void> {
  if (relatedType !== "lead" || !relatedId) return;
  const { data: lead } = await supabase.from("leads")
    .select("id, source, status, email, phone, company, created_at, score, rating")
    .eq("id", relatedId).eq("org_id", orgId).maybeSingle();
  if (lead) await refreshLeadScore(supabase, orgId, lead);
}

async function fieldGuard(
  supabase: Awaited<ReturnType<typeof createClient>>,
  org: { orgId: string; role: string },
  entity: "leads" | "contacts" | "accounts" | "deals",
  id: string,
  payload: Record<string, unknown>,
  path: string
): Promise<void> {
  const locked = lockedFields(
    await loadFieldAccess(supabase, org.orgId, entity, org.role)
  );
  if (locked.size === 0) return;
  const { data: current } = await supabase
    .from(entity).select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  const violation = lockedFieldViolation(
    payload, current as Record<string, unknown> | null, locked
  );
  if (violation) {
    back(path, "error",
      `The "${violation.replace(/_/g, " ")}" field is locked for your role (field permissions). Nothing was changed.`);
  }
}

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

/**
 * Audit + workflow fire, best-effort by design. The audit trail must never
 * block (or fake-fail) the mutation it records: if the service key is
 * missing, the record is already saved and the user must still get their
 * redirect, not an error page for a record that actually succeeded.
 */
async function afterMutationSafe(input: Parameters<typeof afterMutation>[1]) {
  try {
    const svc = await createServiceClient(); await afterMutation(svc, input);
  } catch {
    /* audit/workflows skipped — the mutation itself already succeeded */
  }
}

/**
 * Domain event via the outbox (its workflow consumer fires
 * Automation, plus webhooks/timeline). Only when the event could
 * not persist (pre-migration) fall back to the legacy inline
 * fireWorkflows — never both, so workflows cannot double-fire.
 * Callers must therefore NOT pass `event` to afterMutationSafe for
 * the same mutation (audit only there).
 */
async function emitDomainOrFire(
  supabase: Awaited<ReturnType<typeof createClient>>,
  org: { orgId: string; userId: string },
  event: {
    eventType: string; aggregateType: string; aggregateId: string;
    idempotencyKey?: string | null; payload?: Record<string, unknown>;
  },
  fallbackRecord: Record<string, unknown>
): Promise<void> {
  const emitted = await emitSafe(supabase, {
    orgId: org.orgId, actorId: org.userId, ...event,
  });
  if (emitted) return;
  try {
    const svc = await createServiceClient();
    const { fireWorkflows } = await import("@/lib/workflows");
    await fireWorkflows(
      svc, org.orgId,
      event.eventType as Parameters<typeof fireWorkflows>[2],
      fallbackRecord);
  } catch { /* best-effort, the record already saved */ }
}

function num(v: FormDataEntryValue | null, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Redirect back with an honest banner (?done green / ?error red). */
function back(path: string, kind: "done" | "error", message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(message)}`);
}



/** Viewers are read-only everywhere; reps may edit records RLS lets
 *  them (owned rows), managers+ edit managed tables. The checked
 *  write below is the backstop — a 0-row update is an error banner,
 *  never a green "saved". */
function viewerBlocked(role: string, path: string, what: string): void {
  if (role === "viewer")
    back(path, "error", `Viewers cannot change ${what}. Nothing was changed.`);
}

/* ================================ LEADS ================================ */

export async function createLead(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const first = String(formData.get("first_name") ?? "").trim();
  const last = String(formData.get("last_name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim() || null;
  const phone = String(formData.get("phone") ?? "").trim() || null;
  const company = String(formData.get("company") ?? "").trim() || null;
  const source = String(formData.get("source") ?? "website");
  if (!first || !last) throw new Error("First and last name are required.");
  // Duplicate guard: same email or phone already a lead -> open it instead.
  if (email || phone) {
    let dupQuery = supabase.from("leads").select("id").eq("org_id", org.orgId).limit(1);
    dupQuery = email ? dupQuery.ilike("email", email) : dupQuery.eq("phone", phone as string);
    const { data: dup } = await dupQuery.maybeSingle();
    if (dup) redirect(`/dashboard/leads/${dup.id}?duplicate=1`);
  }
  // Plan record limit (leads + contacts) — enforced on core creates,
  // not only CSV import (P0 §2.11).
  const recordGate = await checkRecordLimit(supabase, org.orgId, org.effectivePlan);
  if (!recordGate.allowed)
    redirect("/dashboard/leads?error=" + encodeURIComponent(recordGate.message!));
  const weights = await loadScoringWeights(supabase, org.orgId);
  const { score, band } = scoreLead({
    source, status: "new", hasEmail: !!email, hasPhone: !!phone, hasCompany: !!company,
    daysSinceCreated: 0, activityCount: 0, lastActivityDaysAgo: null,
  }, weights);
  // Assignment rules apply to manual leads too (audit L6), not only
  // website/API leads; no matching rule = the creator owns it.
  const ownerId = (await pickAssignee(org.orgId, source, { score })) ?? org.userId;
  const { data, error } = await supabase
    .from("leads")
    .insert({
      org_id: org.orgId, owner_id: ownerId, first_name: first, last_name: last,
      company, email, phone, source, rating: band, score,
    })
    .select("id, first_name, last_name, email, phone, source, status, owner_id")
    .single();
  if (error) throw new Error(error.message);
  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: "lead.created", targetType: "lead",
    targetId: data.id,
  });
  await emitDomainOrFire(supabase, org, {
    eventType: "lead.created", aggregateType: "lead", aggregateId: data.id,
    idempotencyKey: createdIdempotencyKey("lead.created", data.id),
    payload: {
      source, email, phone, first_name: first, last_name: last,
      company, owner_id: ownerId, via: "manual",
    },
  }, data as unknown as Record<string, unknown>);
  revalidatePath("/dashboard/leads");
  redirect(`/dashboard/leads?done=${encodeURIComponent("Lead created.")}&highlight=${data.id}&created=1`);
}

export async function updateLead(id: string, formData: FormData) {
  const org = await ctx();
  viewerBlocked(org.role, `/dashboard/leads/${id}`, "leads");
  const supabase = await createClient();
  const status = String(formData.get("status") ?? "new");
  const firstName = String(formData.get("first_name") ?? "").trim();
  const lastName = String(formData.get("last_name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim() || null;
  if (!firstName || !lastName)
    back(`/dashboard/leads/${id}`, "error",
      "First and last name are required. Nothing was changed.");
  if (!["new", "contacted", "qualified", "unqualified", "converted"].includes(status))
    back(`/dashboard/leads/${id}`, "error",
      `Unknown lead status "${status}". Nothing was changed.`);
  if (email && !isValidEmail(email))
    back(`/dashboard/leads/${id}`, "error",
      "That email address is not valid. Nothing was changed.");
  const { data: lead } = await supabase
    .from("leads")
    .select("id, source, status, email, phone, company, created_at, score, rating")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!lead)
    back(`/dashboard/leads/${id}`, "error", "Lead not found. Nothing was changed.");
  const payload = {
    first_name: firstName,
    last_name: lastName,
    company: String(formData.get("company") ?? "").trim() || null,
    email,
    phone: String(formData.get("phone") ?? "").trim() || null,
    source: String(formData.get("source") ?? "website"),
    status,
  };
  await fieldGuard(supabase, org, "leads", id, payload, `/dashboard/leads/${id}`);
  const result = await supabase
    .from("leads")
    .update(payload)
    .eq("id", id)
    .eq("org_id", org.orgId)
    .select("id");
  const failure = writeError(result, "Could not update lead");
  if (failure) back(`/dashboard/leads/${id}`, "error", `${failure} The lead was NOT updated.`);
  // Stored score from REAL engagement (audit R6) — one number,
  // same as the detail-page breakdown.
  await refreshLeadScore(supabase, org.orgId, {
    ...lead!, source: payload.source, status,
    email, phone: payload.phone, company: payload.company,
  });
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "lead.updated", targetType: "lead", targetId: id });
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads?done=" + encodeURIComponent("Lead updated."));
}

export async function deleteLead(id: string) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("You don't have permission to delete.");
  const supabase = await createClient();
  const result = await supabase.from("leads").delete().eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete lead");
  if (failure) back("/dashboard/leads", "error", `${failure} The lead was NOT deleted.`);
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads?done=" + encodeURIComponent("Lead deleted."));
}

/** Convert a lead into contact + account (+ optional deal).
 *  Every insert is checked; on any failure the rows created so far are
 *  rolled back and the lead stays unconverted, so retrying can never
 *  duplicate the conversion. The final lead update is conditional on
 *  the lead not already being converted (double-submit guard). */
export async function convertLead(id: string, formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const leadPath = `/dashboard/leads/${id}`;
  const { data: lead, error: leadError } = await supabase
    .from("leads")
    .select("*")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (leadError) back(leadPath, "error", `Could not load the lead: ${leadError.message} Nothing was converted.`);
  if (!lead) back("/dashboard/leads", "error", "Lead not found. Nothing was converted.");
  if (lead.status === "converted" || lead.converted_contact_id)
    back(leadPath, "error", "This lead is already converted — no duplicate contact was created.");

  const created: { table: string; id: string }[] = [];
  const fail = async (message: string): Promise<never> => {
    // Roll back newest-first (deal → contact → account) so FKs clear.
    const leftovers: string[] = [];
    for (const row of [...created].reverse()) {
      const { data: removed, error } = await supabase
        .from(row.table).delete().eq("id", row.id).eq("org_id", org.orgId).select("id");
      if (error || !removed?.length) leftovers.push(row.table.replace(/s$/, ""));
    }
    back(leadPath, "error",
      `${message} The lead was NOT converted.` +
      (leftovers.length
        ? ` Warning: the partly-created ${leftovers.join(", ")} could not be removed — delete it manually before retrying, or the retry will duplicate it.`
        : " Nothing was left behind; you can safely retry."));
  };

  // Customer dedupe: converting a lead who is already a customer
  // must reuse that contact (matched by email, else phone) and the
  // existing account of the same name — never insert duplicates.
  // Reused rows are NOT in `created`, so a later failure rolls back
  // only rows this conversion actually created.
  const leadEmail = String(lead.email ?? "").trim().toLowerCase();
  const leadPhoneDigits = String(lead.phone ?? "").replace(/\D/g, "");
  type ExistingContact = { id: string; account_id: string | null; email: string | null; phone: string | null };
  let existingContact: ExistingContact | null = null;
  if (leadEmail) {
    const pattern = leadEmail.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
    const { data } = await supabase.from("contacts")
      .select("id, account_id, email, phone")
      .eq("org_id", org.orgId).ilike("email", pattern).limit(5);
    existingContact = ((data ?? []) as ExistingContact[])
      .find((c) => String(c.email ?? "").trim().toLowerCase() === leadEmail) ?? null;
  }
  if (!existingContact && leadPhoneDigits.length >= 7) {
    const suffix = leadPhoneDigits.slice(-10);
    const { data } = await supabase.from("contacts")
      .select("id, account_id, email, phone")
      .eq("org_id", org.orgId).ilike("phone", `%${suffix}%`).limit(10);
    existingContact = ((data ?? []) as ExistingContact[]).find((c) => {
      const digits = String(c.phone ?? "").replace(/\D/g, "");
      return digits.length >= 7 && digits.slice(-10) === suffix;
    }) ?? null;
  }

  // A conversion that creates a NEW contact adds a record, so the
  // plan record limit applies (reusing an existing contact doesn't).
  if (!existingContact) {
    const recordGate = await checkRecordLimit(supabase, org.orgId, org.effectivePlan);
    if (!recordGate.allowed) back(leadPath, "error", recordGate.message!);
  }

  let accountId: string | null = existingContact?.account_id ?? null;
  if (lead.company && !accountId) {
    const pattern = String(lead.company).trim()
      .replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
    const { data: existingAccounts } = await supabase.from("accounts")
      .select("id, name").eq("org_id", org.orgId).ilike("name", pattern).limit(5);
    const match = (existingAccounts ?? []).find(
      (a) => String(a.name).trim().toLowerCase() === String(lead.company).trim().toLowerCase());
    if (match) {
      accountId = match.id;
    } else {
      const { data: account, error } = await supabase
        .from("accounts")
        .insert({ org_id: org.orgId, owner_id: org.userId, name: lead.company, type: "customer" })
        .select("id")
        .single();
      if (error || !account) await fail(`Could not create the account: ${error?.message ?? "unknown error"}.`);
      accountId = account!.id;
      created.push({ table: "accounts", id: account!.id });
    }
  }

  let contactId: string;
  const reusedContact = !!existingContact;
  if (existingContact) {
    contactId = existingContact.id;
    // Link the account + mark customer on the reused contact; a
    // checked write, and the pre-existing row is never rolled back.
    const linked = await supabase.from("contacts").update({
      lifecycle_stage: "customer",
      ...(accountId && !existingContact.account_id ? { account_id: accountId } : {}),
    }).eq("id", contactId).eq("org_id", org.orgId).select("id");
    const linkFailure = writeError(linked, "Could not link the existing contact");
    if (linkFailure) await fail(`${linkFailure}.`);
  } else {
    const { data: contact, error: contactError } = await supabase
      .from("contacts")
      .insert({
        org_id: org.orgId, owner_id: org.userId, account_id: accountId,
        first_name: lead.first_name, last_name: lead.last_name,
        email: lead.email, phone: lead.phone, lifecycle_stage: "customer",
      })
      .select("id")
      .single();
    if (contactError || !contact) await fail(`Could not create the contact: ${contactError?.message ?? "unknown error"}.`);
    contactId = contact!.id;
    created.push({ table: "contacts", id: contact!.id });
  }

  const makeDeal = formData.get("make_deal") === "on";
  let dealId: string | null = null;
  if (makeDeal) {
    const dealRow = {
      org_id: org.orgId, owner_id: org.userId, account_id: accountId, contact_id: contactId,
      title: `${lead.company ?? lead.last_name} — New deal`,
      stage: "Qualification", amount_paise: Math.round(num(formData.get("amount_rupees")) * 100),
      probability: 10,
    };
    // lead_id is the canonical lead→deal trace (Phase 2-A); the
    // legacy source marker stays for pre-migration readers.
    let dealResult = await supabase.from("deals")
      .insert({ ...dealRow, lead_id: id, source: `lead:${id}` })
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
    if (dealResult.error) {
      dealResult = await supabase.from("deals")
        .insert({ ...dealRow, source: `lead:${id}` })
        .select("id").single();
    }
    const { data: deal, error } = dealResult;
    if (error || !deal) await fail(`Could not create the deal: ${error?.message ?? "unknown error"}.`);
    dealId = deal!.id;
    created.push({ table: "deals", id: deal!.id });
  }

  const marked = await supabase
    .from("leads")
    .update({ status: "converted", converted_contact_id: contactId, converted_account_id: accountId })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .neq("status", "converted")
    .select("id");
  const markFailure = writeError(marked, "Could not mark the lead converted");
  if (markFailure) await fail(`${markFailure}.`);

  // History preservation (audit R7): notes/activities/open tasks/
  // enrollments and email-carrying customer records move onto the
  // contact with canonical FKs; the lead page reads back through
  // the conversion alias, so nothing vanishes from either side.
  const preserved = await preserveLeadHistoryOnConversion(supabase, {
    orgId: org.orgId, leadId: id, contactId, accountId,
    email: lead.email,
  }).catch(() => ({} as Record<string, number>));

  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: "lead.converted", targetType: "lead",
    targetId: id, detail: { contact_id: contactId, account_id: accountId, deal_id: dealId, preserved },
  });
  // Conversion creates real contact/deal records — same created
  // events as the manual doors, emitted only after the conversion
  // is fully committed (never for rolled-back rows).
  if (!reusedContact) await emitSafe(supabase, {
    orgId: org.orgId, eventType: "contact.created",
    aggregateType: "contact", aggregateId: contactId, actorId: org.userId,
    idempotencyKey: createdIdempotencyKey("contact.created", contactId),
    payload: { email: lead.email, phone: lead.phone, lead_id: id, via: "lead_conversion" },
  });
  if (dealId) {
    await emitDomainOrFire(supabase, org, {
      eventType: "deal.created", aggregateType: "deal", aggregateId: dealId,
      idempotencyKey: createdIdempotencyKey("deal.created", dealId),
      payload: {
        stage: "Qualification", contact_id: contactId,
        account_id: accountId, lead_id: id, via: "lead_conversion",
      },
    }, { id: dealId, stage: "Qualification", contact_id: contactId, account_id: accountId });
  }
  revalidatePath("/dashboard/leads");
  const doneMsg = encodeURIComponent(reusedContact
    ? "Lead converted — matched the existing customer, no duplicate contact created."
    : "Lead converted.");
  redirect(dealId
    ? `/dashboard/deals/${dealId}?done=${doneMsg}`
    : `/dashboard/contacts/${contactId}?done=${doneMsg}`);
}

/* ============================== CONTACTS =============================== */

export async function createContact(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  // Plan record limit (leads + contacts) on core creates (P0 §2.11).
  const recordGate = await checkRecordLimit(supabase, org.orgId, org.effectivePlan);
  if (!recordGate.allowed)
    redirect("/dashboard/contacts?error=" + encodeURIComponent(recordGate.message!));
  const { data, error } = await supabase.from("contacts").insert({
    org_id: org.orgId, owner_id: org.userId,
    first_name: String(formData.get("first_name") ?? "").trim(),
    last_name: String(formData.get("last_name") ?? "").trim(),
    email: String(formData.get("email") ?? "").trim() || null,
    phone: String(formData.get("phone") ?? "").trim() || null,
    title: String(formData.get("title") ?? "").trim() || null,
    account_id: String(formData.get("account_id") ?? "") || null,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create contact.");
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "contact.created",
    aggregateType: "contact", aggregateId: data.id, actorId: org.userId,
    idempotencyKey: createdIdempotencyKey("contact.created", data.id),
    payload: {
      email: String(formData.get("email") ?? "").trim() || null,
      phone: String(formData.get("phone") ?? "").trim() || null,
      via: "manual",
    },
  });
  revalidatePath("/dashboard/contacts");
  redirect(`/dashboard/contacts?done=${encodeURIComponent("Contact created.")}&highlight=${data.id}&created=1`);
}


export async function updateContact(id: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/contacts/${id}`;
  viewerBlocked(org.role, path, "contacts");
  const first = String(formData.get("first_name") ?? "").trim().slice(0, 80);
  const last = String(formData.get("last_name") ?? "").trim().slice(0, 80);
  const email = String(formData.get("email") ?? "").trim().slice(0, 254) || null;
  if (!first || !last) back(path, "error", "First and last name are required. Nothing was changed.");
  if (email && !isValidEmail(email)) back(path, "error", "That email is not valid. Nothing was changed.");
  const stage = String(formData.get("lifecycle_stage") ?? "lead");
  const supabase = await createClient();
  const accountId = String(formData.get("account_id") ?? "") || null;
  if (accountId) {
    const { data: account } = await supabase.from("accounts").select("id")
      .eq("id", accountId).eq("org_id", org.orgId).maybeSingle();
    if (!account) back(path, "error", "That account is not in this workspace. Nothing was changed.");
  }
  const contactPayload = {
    first_name: first, last_name: last, email,
    phone: String(formData.get("phone") ?? "").trim().slice(0, 30) || null,
    title: String(formData.get("title") ?? "").trim().slice(0, 120) || null,
    lifecycle_stage: ["lead", "mql", "sql", "customer", "churned"].includes(stage) ? stage : "lead",
    ...(formData.has("account_id") ? { account_id: accountId } : {}),
  };
  await fieldGuard(supabase, org, "contacts", id, contactPayload, path);
  const result = await supabase.from("contacts").update(contactPayload)
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not update contact");
  if (failure) back(path, "error", `${failure} The contact was NOT changed.`);
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "contact.updated", targetType: "contact", targetId: id });
  revalidatePath("/dashboard/contacts"); revalidatePath(path);
  back(path, "done", "Contact updated.");
}

export async function deleteContact(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/contacts", "error", "You don't have permission to delete contacts. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("contacts").delete().eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete contact");
  if (failure) back("/dashboard/contacts", "error", `${failure} The contact was NOT deleted.`);
  revalidatePath("/dashboard/contacts");
  redirect("/dashboard/contacts?done=" + encodeURIComponent("Contact deleted."));
}

/* ============================== ACCOUNTS =============================== */

export async function createAccount(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data, error } = await supabase.from("accounts").insert({
    org_id: org.orgId, owner_id: org.userId,
    name: String(formData.get("name") ?? "").trim(),
    type: String(formData.get("type") ?? "prospect"),
    industry: String(formData.get("industry") ?? "").trim() || null,
    website: String(formData.get("website") ?? "").trim() || null,
    phone: String(formData.get("phone") ?? "").trim() || null,
    billing_city: String(formData.get("billing_city") ?? "").trim() || null,
    billing_country: String(formData.get("billing_country") ?? "").trim() || null,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create account.");
  revalidatePath("/dashboard/accounts");
  redirect(`/dashboard/accounts?done=${encodeURIComponent("Account created.")}&highlight=${data.id}&created=1`);
}


export async function updateAccount(id: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/accounts/${id}`;
  viewerBlocked(org.role, path, "accounts");
  const name = String(formData.get("name") ?? "").trim().slice(0, 160);
  if (!name) back(path, "error", "Account name is required. Nothing was changed.");
  const type = String(formData.get("type") ?? "prospect");
  const supabase = await createClient();
  const accountPayload = {
    name,
    type: ["customer", "prospect", "partner", "vendor"].includes(type) ? type : "prospect",
    industry: String(formData.get("industry") ?? "").trim().slice(0, 120) || null,
    website: String(formData.get("website") ?? "").trim().slice(0, 300) || null,
    phone: String(formData.get("phone") ?? "").trim().slice(0, 30) || null,
    billing_city: String(formData.get("billing_city") ?? "").trim().slice(0, 120) || null,
    billing_country: String(formData.get("billing_country") ?? "").trim().slice(0, 120) || null,
  };
  await fieldGuard(supabase, org, "accounts", id, accountPayload, path);
  const result = await supabase.from("accounts").update(accountPayload)
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not update account");
  if (failure) back(path, "error", `${failure} The account was NOT changed.`);
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "account.updated", targetType: "account", targetId: id });
  revalidatePath("/dashboard/accounts"); revalidatePath(path);
  back(path, "done", "Account updated.");
}

export async function deleteAccount(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/accounts", "error", "You don't have permission to delete accounts. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("accounts").delete().eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete account");
  if (failure) back("/dashboard/accounts", "error", `${failure} The account was NOT deleted.`);
  revalidatePath("/dashboard/accounts");
  redirect("/dashboard/accounts?done=" + encodeURIComponent("Account deleted."));
}

/* ================================ DEALS ================================ */

export async function createDeal(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const stage = String(formData.get("stage") ?? "Qualification");
  // Canonical customer link: explicit ids validated in-org, missing
  // contact/account filled from the lead (converted) or email.
  const dealLink = await resolveCustomerLink(supabase, org.orgId, {
    email: String(formData.get("customer_email") ?? "") || null,
    contactId: String(formData.get("contact_id") ?? "") || null,
    accountId: String(formData.get("account_id") ?? "") || null,
    leadId: String(formData.get("lead_id") ?? "") || null,
  });
  const pipelineId = String(formData.get("pipeline_id") ?? "") || null;
  let stageLookup = supabase.from("deal_stages")
    .select("probability_default, pipeline_id, forecast_category")
    .eq("org_id", org.orgId).eq("name", stage);
  if (pipelineId) stageLookup = stageLookup.eq("pipeline_id", pipelineId);
  const { data: stageRow } = await stageLookup.maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const { data, error } = await supabase
    .from("deals")
    .insert({
      org_id: org.orgId, owner_id: org.userId,
      title: String(formData.get("title") ?? "").trim(),
      account_id: dealLink.accountId,
      contact_id: dealLink.contactId,
      lead_id: dealLink.leadId,
      stage,
      pipeline_id: pipelineId ?? stageRow?.pipeline_id ?? null,
      next_step: String(formData.get("next_step") ?? "").trim() || null,
      territory: String(formData.get("territory") ?? "").trim() || null,
      amount_paise: Math.round(num(formData.get("amount_rupees")) * 100),
      probability: stageRow?.probability_default ?? 10,
      expected_close_date: String(formData.get("expected_close_date") ?? "") || null,
    })
    .select("id, title, stage, amount_paise, owner_id")
    .single()
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (error && error.message === "pre-migration") {
    const retry = await supabase.from("deals").insert({
      org_id: org.orgId, owner_id: org.userId,
      title: String(formData.get("title") ?? "").trim(),
      account_id: dealLink.accountId,
      contact_id: dealLink.contactId,
      stage,
      amount_paise: Math.round(num(formData.get("amount_rupees")) * 100),
      probability: stageRow?.probability_default ?? 10,
      expected_close_date: String(formData.get("expected_close_date") ?? "") || null,
    }).select("id, title, stage, amount_paise, owner_id").single();
    if (retry.error || !retry.data) throw new Error(retry.error?.message ?? "Could not create deal.");
    await afterMutationSafe({
      orgId: org.orgId, actorId: org.userId, action: "deal.created", targetType: "deal",
      targetId: retry.data.id,
    });
    await emitDomainOrFire(supabase, org, {
      eventType: "deal.created", aggregateType: "deal", aggregateId: retry.data.id,
      idempotencyKey: createdIdempotencyKey("deal.created", retry.data.id),
      payload: {
        title: retry.data.title, stage: retry.data.stage,
        amount_paise: retry.data.amount_paise, owner_id: org.userId, via: "manual",
      },
    }, retry.data as unknown as Record<string, unknown>);
    revalidatePath("/dashboard/deals");
    redirect(`/dashboard/deals?done=${encodeURIComponent("Deal created.")}&highlight=${retry.data.id}&created=1`);
  }
  if (error || !data) throw new Error(error?.message ?? "Could not create deal.");
  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: "deal.created", targetType: "deal",
    targetId: data.id,
  });
  await emitDomainOrFire(supabase, org, {
    eventType: "deal.created", aggregateType: "deal", aggregateId: data.id,
    idempotencyKey: createdIdempotencyKey("deal.created", data.id),
    payload: {
      title: data.title, stage: data.stage,
      amount_paise: data.amount_paise, owner_id: org.userId, via: "manual",
    },
  }, data as unknown as Record<string, unknown>);
  revalidatePath("/dashboard/deals");
  redirect(`/dashboard/deals?${pipelineId ? `pipeline=${pipelineId}&` : ""}done=${encodeURIComponent("Deal created.")}&highlight=${data.id}&created=1`);
}

/** Move a deal to another stage (kanban drag or detail action).
 *  Blueprint-lite gating: the target stage may require fields / a note
 *  before a deal can enter it (Zoho Blueprint, HubSpot required
 *  properties). Returns a result instead of throwing so the board can
 *  show the exact reason and roll the card back. */
export async function moveDealStage(
  id: string, stage: string,
): Promise<{ ok: boolean; error?: string }> {
  const org = await ctx();
  const supabase = await createClient();
  const { data: deal } = await supabase
    .from("deals")
    .select("id, title, stage, amount_paise, probability, created_at, expected_close_date, contact_id, account_id, owner_id, source, pipeline_id, next_step, decision_maker")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single()
    .then((r) => r, () => ({ data: null }));
  const dealRow = deal ?? (await supabase.from("deals")
    .select("id, title, stage, amount_paise, probability, created_at, expected_close_date, contact_id, account_id, owner_id, source")
    .eq("id", id).eq("org_id", org.orgId).single()).data as
    (Record<string, unknown> & { id: string; stage: string; probability: number }) | null;
  if (!dealRow) return { ok: false, error: "Deal not found." };

  let stageQuery = supabase.from("deal_stages")
    .select("probability_default, is_closed_won, is_closed_lost, required_fields, requires_note, forecast_category")
    .eq("org_id", org.orgId).eq("name", stage);
  if (dealRow.pipeline_id) stageQuery = stageQuery.eq("pipeline_id", dealRow.pipeline_id as string);
  const { data: stageRow } = await stageQuery.maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const stageInfo = stageRow ?? (await supabase.from("deal_stages")
    .select("probability_default, is_closed_won, is_closed_lost")
    .eq("org_id", org.orgId).eq("name", stage).maybeSingle()).data as
    { probability_default?: number; is_closed_won?: boolean; is_closed_lost?: boolean;
      required_fields?: string[]; requires_note?: boolean; forecast_category?: string } | null;

  // --- Stage gate -----------------------------------------------------
  const required = Array.isArray(stageInfo?.required_fields)
    ? stageInfo.required_fields : [];
  const checks: Record<string, [boolean, string]> = {
    amount: [Number(dealRow.amount_paise) > 0, "deal amount"],
    expected_close_date: [!!dealRow.expected_close_date, "expected close date"],
    account: [!!dealRow.account_id, "account"],
    contact: [!!dealRow.contact_id, "contact"],
    next_step: [!!dealRow.next_step, "next step"],
    decision_maker: [!!dealRow.decision_maker, "decision maker"],
    source: [!!dealRow.source, "source"],
  };
  const missing = required.filter((k) => checks[k] && !checks[k][0])
    .map((k) => checks[k][1]);
  if (stageInfo?.requires_note) {
    const { count } = await supabase.from("notes")
      .select("id", { count: "exact", head: true })
      .eq("org_id", org.orgId).eq("related_type", "deal").eq("related_id", id);
    if (!count) missing.push("a note on the deal");
  }
  if (missing.length > 0) {
    return {
      ok: false,
      error: `“${stage}” requires ${missing.join(", ")} first. Open the deal and fill it in.`,
    };
  }

  const probability = stageInfo?.probability_default ?? dealRow.probability;
  const update: Record<string, unknown> = { stage, probability };
  if (stageInfo?.forecast_category &&
      ["commit", "best_case", "pipeline", "omitted"].includes(stageInfo.forecast_category)) {
    update.forecast_category = stageInfo.forecast_category;
  }
  const previousStage = String(dealRow.stage ?? "");
  const moved = await supabase.from("deals")
    .update(update).eq("id", id).eq("org_id", org.orgId).select("id");
  if (moved.error || !moved.data?.length) {
    // Pre-migration fallback (forecast_category column may not exist yet).
    const retry = await supabase.from("deals").update({ stage, probability })
      .eq("id", id).eq("org_id", org.orgId).select("id");
    if (retry.error || !retry.data?.length)
      return { ok: false, error: "Deal stage was NOT changed (record not found, or your role cannot change it)." };
  }

  const event = dealStageEventType({
    stage,
    isClosedWon: stageInfo?.is_closed_won ?? null,
    isClosedLost: stageInfo?.is_closed_lost ?? null,
  });
  // Same-stage "move" (double-click / re-drop on the same column)
  // is not a transition — no event, so deal.won etc. cannot
  // double-fire. A real transition's idempotency key is unique per
  // move (A→B→A→B are three real events), while the same-stage
  // guard above stops the accidental repeat.
  if (previousStage !== stage) {
    await afterMutationSafe({
      orgId: org.orgId, actorId: org.userId, action: `deal.${event.split(".")[1]}`,
      targetType: "deal", targetId: id,
      detail: { from_stage: previousStage, to_stage: stage },
    });
    await emitDomainOrFire(supabase, org, {
      eventType: event, aggregateType: "deal", aggregateId: id,
      idempotencyKey:
        `${event.replace(".", "-")}:${id}:${previousStage}->${stage}:${Date.now()}`,
      payload: {
        title: dealRow.title, stage, previous_stage: previousStage,
        amount_paise: dealRow.amount_paise, probability,
        contact_id: dealRow.contact_id ?? null,
        account_id: dealRow.account_id ?? null,
        owner_id: dealRow.owner_id ?? null, via: "manual",
      },
    }, { ...dealRow, stage, probability, previous_stage: previousStage });
  }

  // Catering Deal-Won -> fulfilment project (prep/bake/deliver tasks).
  // Only for Catering-pipeline deals (or page-catering deals whose
  // pipeline could not be created) — createCateringProjectOnWon itself
  // is idempotent, so re-moving into Won never duplicates the project.
  // Best-effort: a failure here must never break the stage move, which
  // has already succeeded; it is logged + notified instead.
  const isWon = stageInfo?.is_closed_won === true ||
    /^(won|closed won)$/i.test(stage);
  if (isWon) {
    try {
      const svc = await createServiceClient();
      let isCatering = String(dealRow.source ?? "")
        .toLowerCase().startsWith("page-catering");
      if (!isCatering && dealRow.pipeline_id) {
        const { data: pipeline } = await svc.from("pipelines")
          .select("name").eq("org_id", org.orgId)
          .eq("id", dealRow.pipeline_id as string).maybeSingle()
          .then((r) => r, () => ({ data: null }));
        isCatering = /^catering$/i.test(String(pipeline?.name ?? ""));
      }
      if (isCatering) {
        const { createCateringProjectOnWon } =
          await import("@/lib/page-flows/catering");
        const result = await createCateringProjectOnWon(svc, org.orgId, id);
        if (!result.ok) {
          console.error(
            `Catering project on won failed for deal ${id}:`,
            result.error, result.warnings);
          await svc.from("notifications").insert({
            org_id: org.orgId, profile_id: org.userId,
            title: "Catering project not created",
            body: `Deal moved to ${stage}, but its fulfilment project ` +
              `could not be created (${result.error ?? "unknown error"}). ` +
              "Create it manually from Projects.",
            link: "/dashboard/deals",
          }).then(() => undefined, () => undefined);
        } else if (!result.deduped && result.ids.projectId) {
          await svc.from("notifications").insert({
            org_id: org.orgId, profile_id: org.userId,
            title: "Catering fulfilment project created",
            body: "Prep, bake and deliver tasks were created for the won catering deal.",
            link: "/dashboard/projects",
          }).then(() => undefined, () => undefined);
          revalidatePath("/dashboard/projects");
        }
      }
    } catch (err) {
      console.error(`Catering project on won failed for deal ${id}:`, err);
    }
  }
  revalidatePath("/dashboard/deals");
  return { ok: true };
}

export async function deleteDeal(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/deals", "error", "You don't have permission to delete deals. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("deals").delete().eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete deal");
  if (failure) back("/dashboard/deals", "error", `${failure} The deal was NOT deleted.`);
  revalidatePath("/dashboard/deals");
  redirect("/dashboard/deals?done=" + encodeURIComponent("Deal deleted."));
}


/** Core deal fields (title/amount/close date/probability). Stage
 *  moves stay in moveDealStage (stage gates + events); CRM detail
 *  fields stay in updateDealCrmFields — no duplicate editors. */
export async function updateDeal(id: string, formData: FormData) {
  const org = await ctx();
  const path = `/dashboard/deals/${id}`;
  viewerBlocked(org.role, path, "deals");
  const title = String(formData.get("title") ?? "").trim().slice(0, 200);
  if (!title) back(path, "error", "Deal title is required. Nothing was changed.");
  const amountRupees = Number(formData.get("amount_rupees"));
  if (!Number.isFinite(amountRupees) || amountRupees < 0)
    back(path, "error", "Deal amount must be ₹0 or more. Nothing was changed.");
  const probability = Math.trunc(Number(formData.get("probability")));
  const supabase = await createClient();
  const dealPayload = {
    title,
    amount_paise: Math.round(Math.min(amountRupees, 100_000_000) * 100),
    expected_close_date: String(formData.get("expected_close_date") ?? "") || null,
    ...(Number.isFinite(probability)
      ? { probability: Math.min(100, Math.max(0, probability)) } : {}),
  };
  await fieldGuard(supabase, org, "deals", id, dealPayload, path);
  const result = await supabase.from("deals").update(dealPayload)
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not update deal");
  if (failure) back(path, "error", `${failure} The deal was NOT changed.`);
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "deal.updated", targetType: "deal", targetId: id });
  revalidatePath("/dashboard/deals"); revalidatePath(path);
  back(path, "done", "Deal updated.");
}

/* ========================== TASKS & ACTIVITIES ========================= */

export async function createTask(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data, error } = await supabase.from("tasks").insert({
    org_id: org.orgId, owner_id: org.userId,
    title: String(formData.get("title") ?? "").trim(),
    description: String(formData.get("description") ?? "").trim() || null,
    due_at: String(formData.get("due_at") ?? "") || null,
    priority: String(formData.get("priority") ?? "medium"),
    related_type: String(formData.get("related_type") ?? "") || null,
    related_id: String(formData.get("related_id") ?? "") || null,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create task.");
  revalidatePath("/dashboard/tasks");
  redirect(`/dashboard/tasks?done=${encodeURIComponent("Task created.")}&highlight=${data.id}&created=1`);
}

export async function toggleTask(id: string, done: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase
    .from("tasks")
    .update({ status: done ? "done" : "open" })
    .eq("id", id)
    .eq("org_id", org.orgId)
    .select("id");
  const failure = writeError(result, done ? "Could not complete task" : "Could not reopen task");
  if (failure) back("/dashboard/tasks", "error", `${failure} The task was NOT changed.`);
  revalidatePath("/dashboard/tasks");
  back("/dashboard/tasks", "done", done ? "Task completed." : "Task reopened.");
}

export async function logActivity(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const subject = String(formData.get("subject") ?? "").trim().slice(0, 200);
  if (!subject)
    back("/dashboard/activities", "error", "Give the activity a subject first — nothing was logged.");
  const kindRaw = String(formData.get("kind") ?? "note");
  const kind = ["call", "meeting", "email", "whatsapp", "note"].includes(kindRaw) ? kindRaw : "note";
  const relatedId = String(formData.get("related_id") ?? "").trim();
  if (relatedId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(relatedId))
    back("/dashboard/activities", "error",
      "That record ID is not a valid UUID — copy it from the record page URL, or leave it blank. Nothing was logged.");
  const { error } = await supabase.from("activities").insert({
    org_id: org.orgId, owner_id: org.userId,
    kind,
    subject,
    body: String(formData.get("body") ?? "").trim().slice(0, 2000) || null,
    related_type: String(formData.get("related_type") ?? "") || null,
    related_id: relatedId || null,
    completed_at: new Date().toISOString(),
  });
  if (error)
    back("/dashboard/activities", "error", `Could not log the activity: ${error.message} Nothing was saved.`);
  await refreshScoreIfLead(
    supabase, org.orgId,
    String(formData.get("related_type") ?? "") || null, relatedId || null);
  revalidatePath("/dashboard/activities");
  back("/dashboard/activities", "done", `Activity logged: ${subject}`);
}

export async function addNote(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const relatedType = String(formData.get("related_type") ?? "");
  const relatedId = String(formData.get("related_id") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!body) throw new Error("Note is empty.");
  const { error } = await supabase.from("notes").insert({
    org_id: org.orgId, owner_id: org.userId, related_type: relatedType, related_id: relatedId, body,
  });
  if (error) throw new Error(error.message);
  // A note is engagement too — refreshLeadScore counts notes.
  await refreshScoreIfLead(supabase, org.orgId, relatedType, relatedId);
  // @mentions: notify mentioned teammates (by email) in-app.
  const mentioned = [...new Set(
    (body.match(/@[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []).map((m) => m.slice(1).toLowerCase())
  )].slice(0, 10);
  if (mentioned.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles").select("id, email").in("email", mentioned);
    const targets = (profiles ?? []).filter((pr) => pr.id !== org.userId);
    if (targets.length > 0) {
      await supabase.from("notifications").insert(
        targets.map((t) => ({
          org_id: org.orgId,
          profile_id: t.id,
          title: "You were mentioned in a note",
          body: body.slice(0, 180),
          link: `/dashboard/${relatedType}s/${relatedId}`,
        }))
      ).then(() => undefined, () => undefined);
    }
  }
  revalidatePath(`/dashboard/${relatedType}s/${relatedId}`);
}

/* ============================== PRODUCTS =============================== */

export async function createProduct(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data, error } = await supabase.from("products").insert({
    org_id: org.orgId,
    name: String(formData.get("name") ?? "").trim(),
    sku: String(formData.get("sku") ?? "").trim() || null,
    price_paise: Math.round(num(formData.get("price_rupees")) * 100),
    description: String(formData.get("description") ?? "").trim() || null,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create product.");
  revalidatePath("/dashboard/products");
  redirect(`/dashboard/products?done=${encodeURIComponent("Product created.")}&highlight=${data.id}&created=1`);
}


/** Name/price/SKU/description. Stock stays in adjustStock and
 *  batch/barcode meta in updateProductMeta — no duplicate editors.
 *  Products are a managed table (RLS: managers+), so gate here too. */
export async function updateProduct(id: string, formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/inventory", "error", "Only owners, admins and managers can edit products. Nothing was changed.");
  const name = String(formData.get("name") ?? "").trim().slice(0, 160);
  if (!name) back("/dashboard/inventory", "error", "Product name is required. Nothing was changed.");
  const priceRupees = Number(formData.get("price_rupees"));
  if (!Number.isFinite(priceRupees) || priceRupees < 0)
    back("/dashboard/inventory", "error", "Product price must be ₹0 or more. Nothing was changed.");
  const supabase = await createClient();
  const baseUpdate = {
    name,
    sku: String(formData.get("sku") ?? "").trim().slice(0, 80) || null,
    price_paise: Math.round(Math.min(priceRupees, 100_000_000) * 100),
    description: String(formData.get("description") ?? "").trim().slice(0, 500) || null,
  };
  const costRupees = Number(formData.get("cost_rupees"));
  const gstRaw = formData.get("gst_percent");
  let result = await supabase.from("products").update({
    ...baseUpdate,
    ...(Number.isFinite(costRupees) && formData.get("cost_rupees") !== null
      ? { cost_price_paise: Math.round(Math.max(0, costRupees) * 100) } : {}),
    ...(gstRaw !== null && String(gstRaw) !== ""
      ? { gst_rate: Math.min(100, Math.max(0, Number(gstRaw) || 0)) } : {}),
    ...(formData.get("hsn_code") !== null
      ? { hsn_code: String(formData.get("hsn_code") ?? "").trim().slice(0, 12) || null } : {}),
  }).eq("id", id).eq("org_id", org.orgId).select("id");
  if (result.error && /cost_price|gst_rate|hsn|column|schema cache|PGRST204/i.test(result.error.message))
    result = await supabase.from("products").update(baseUpdate)
      .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not update product");
  if (failure) back("/dashboard/inventory", "error", `${failure} The product was NOT changed.`);
  revalidatePath("/dashboard/inventory"); revalidatePath("/dashboard/products");
  back("/dashboard/inventory", "done", `Product “${name}” updated.`);
}

/* =============================== QUOTES ================================ */

export async function createQuote(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  // Canonical customer link: inherit from the deal when present,
  // else resolve explicit ids / customer email inside this org.
  const quoteDealId = String(formData.get("deal_id") ?? "") || null;
  let quoteLink = await resolveCustomerLink(supabase, org.orgId, {
    email: String(formData.get("customer_email") ?? "") || null,
    contactId: String(formData.get("contact_id") ?? "") || null,
    accountId: String(formData.get("account_id") ?? "") || null,
    leadId: String(formData.get("lead_id") ?? "") || null,
  });
  if (quoteDealId && (!quoteLink.contactId || !quoteLink.leadId)) {
    const { data: deal } = await supabase.from("deals").select("*")
      .eq("id", quoteDealId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (deal) {
      const d = deal as Record<string, unknown>;
      quoteLink = {
        contactId: quoteLink.contactId ?? (d.contact_id as string) ?? null,
        accountId: quoteLink.accountId ?? (d.account_id as string) ?? null,
        leadId: quoteLink.leadId ?? (d.lead_id as string) ??
          (typeof d.source === "string" && d.source.startsWith("lead:")
            ? d.source.slice(5) : null),
      };
    }
  }
  const quoteRow = {
    org_id: org.orgId, owner_id: org.userId,
    deal_id: quoteDealId,
    account_id: quoteLink.accountId,
    contact_id: quoteLink.contactId,
    customer_email: String(formData.get("customer_email") ?? "").trim() || null,
    customer_name: String(formData.get("customer_name") ?? "").trim() || null,
    valid_until: String(formData.get("valid_until") ?? "") || null,
    notes: String(formData.get("notes") ?? "").trim() || null,
  };
  let quoteResult = await supabase.from("quotes")
    .insert({ ...quoteRow, lead_id: quoteLink.leadId })
    .select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (quoteResult.error) {
    // Pre-migration shapes: drop lead_id, then customer_* columns.
    quoteResult = await supabase.from("quotes").insert(quoteRow)
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
    if (quoteResult.error) {
      const { customer_email: _e, customer_name: _n, ...coreRow } = quoteRow;
      quoteResult = await supabase.from("quotes").insert(coreRow)
        .select("id").single();
    }
  }
  const { data: quote, error } = quoteResult;
  if (error || !quote) throw new Error(error?.message ?? "Could not create quote.");
  // Items arrive as JSON from the form.
  const items: { product_id?: string; description: string; qty: number; unit_price_paise: number }[] =
    JSON.parse(String(formData.get("items") ?? "[]"));
  const rows = items
    .filter((i) => i.description?.trim() && i.qty > 0)
    .map((i) => ({
      quote_id: quote.id,
      product_id: i.product_id || null,
      description: i.description.trim(),
      qty: i.qty,
      unit_price_paise: i.unit_price_paise,
    }));
  if (rows.length) {
    const { error: itemErr } = await supabase.from("quote_items").insert(rows);
    if (itemErr) throw new Error(itemErr.message);
  }
  revalidatePath("/dashboard/quotes");
  redirect(`/dashboard/quotes/${quote.id}`);
}

export async function updateQuoteStatus(id: string, status: string) {
  const org = await ctx();
  if (!["draft", "sent", "accepted", "rejected", "expired"].includes(status))
    back("/dashboard/quotes", "error", `Unknown quote status "${status}". Nothing was changed.`);
  const supabase = await createClient();
  const result = await supabase.from("quotes").update({ status })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not update quote status");
  // No status save → no quote.accepted event, no green banner.
  if (failure) back("/dashboard/quotes", "error", `${failure} The quote status was NOT changed.`);
  if (status === "accepted") {
    // Cross-app event (Phase 4); best-effort, pre-migration no-op.
    const svc = await createServiceClient().catch(() => null);
    if (svc) {
      const { emitAndProcess } = await import("@/lib/integration/events");
      await emitAndProcess(svc, {
        orgId: org.orgId, eventType: "quote.accepted",
        aggregateType: "quote", aggregateId: id, actorId: org.userId,
        idempotencyKey: `quote-accepted:${id}`, payload: {},
      }).catch(() => undefined);
    }
  }
  revalidatePath("/dashboard/quotes");
  revalidatePath(`/dashboard/quotes/${id}`);
  back("/dashboard/quotes", "done", `Quote marked ${status}.`);
}


export async function deleteQuote(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/quotes", "error", "You don't have permission to delete quotes. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("quotes").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete quote");
  if (failure) back("/dashboard/quotes", "error", `${failure} The quote was NOT deleted.`);
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "quote.deleted", targetType: "quote", targetId: id });
  revalidatePath("/dashboard/quotes");
  back("/dashboard/quotes", "done", "Quote deleted.");
}

/* ============================== CAMPAIGNS ============================== */

export async function createCampaign(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data, error } = await supabase.from("campaigns").insert({
    org_id: org.orgId,
    name: String(formData.get("name") ?? "").trim(),
    type: String(formData.get("type") ?? "email"),
    status: String(formData.get("status") ?? "planned"),
    start_date: String(formData.get("start_date") ?? "") || null,
    end_date: String(formData.get("end_date") ?? "") || null,
    budget_paise: Math.round(num(formData.get("budget_rupees")) * 100),
    subject_b: String(formData.get("subject_b") ?? "").trim() || null,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create campaign.");
  revalidatePath("/dashboard/campaigns");
  redirect(`/dashboard/campaigns?done=${encodeURIComponent("Campaign created.")}&highlight=${data.id}&created=1`);
}


export async function deleteCampaign(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/campaigns", "error", "You don't have permission to delete campaigns. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("campaigns").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete campaign");
  if (failure) back("/dashboard/campaigns", "error", `${failure} The campaign was NOT deleted.`);
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "campaign.deleted", targetType: "campaign", targetId: id });
  revalidatePath("/dashboard/campaigns");
  back("/dashboard/campaigns", "done", "Campaign deleted.");
}

/** Duplicate as a fresh planned campaign: content/segment/A-B copied,
 *  members and sent stats are NOT (a copy must never look sent). */
export async function duplicateCampaign(id: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/campaigns", "error", "Only owners, admins and managers can duplicate campaigns. Nothing was created.");
  const supabase = await createClient();
  const { data: source, error: loadError } = await supabase.from("campaigns")
    .select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (loadError || !source)
    back("/dashboard/campaigns", "error", "Campaign not found. Nothing was created.");
  const row = source as unknown as Record<string, unknown>;
  const copy: Record<string, unknown> = {
    org_id: org.orgId,
    name: `${String(row.name ?? "Campaign")} (copy)`.slice(0, 200),
    type: row.type ?? "email", status: "planned",
    start_date: row.start_date ?? null, end_date: row.end_date ?? null,
    budget_paise: row.budget_paise ?? 0,
  };
  // Optional depth columns: copy only when the row actually has them
  // (pre-migration workspaces simply get the core copy).
  for (const key of ["subject", "subject_b", "body", "blocks", "segment", "ab_split_percent"])
    if (key in row) copy[key] = row[key];
  const { data: created, error } = await supabase.from("campaigns")
    .insert(copy).select("id").single();
  if (error || !created)
    back("/dashboard/campaigns", "error", `Could not duplicate campaign: ${error?.message ?? "unknown error"} Nothing was created.`);
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "campaign.duplicated", targetType: "campaign", targetId: created!.id, detail: { source_id: id } });
  revalidatePath("/dashboard/campaigns");
  back("/dashboard/campaigns", "done", `Campaign duplicated as “${String(copy.name)}” (planned, no members copied).`);
}

/* ================================ CASES ================================ */

export async function createCase(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  // Shared core with the Urbis desk.create_ticket tool (SLA policy).
  const data = await createTicketCore(supabase, {
    orgId: org.orgId, userId: org.userId,
    subject: String(formData.get("subject") ?? ""),
    description: String(formData.get("description") ?? "") || null,
    priority: String(formData.get("priority") ?? "medium"),
    accountId: String(formData.get("account_id") ?? "") || null,
    contactId: String(formData.get("contact_id") ?? "") || null,
    departmentId: String(formData.get("department_id") ?? "") || null,
    ticketType: String(formData.get("ticket_type") ?? "question"),
    channel: String(formData.get("channel") ?? "manual"),
    category: String(formData.get("category") ?? "") || null,
    customerEmail: String(formData.get("customer_email") ?? "") || null,
    leadId: String(formData.get("lead_id") ?? "") || null,
  });
  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: "case.created", targetType: "case",
    targetId: String(data.id),
  });
  // Domain event via outbox (Phase 6): its workflow consumer fires
  // Automation. Only when the event could not persist (pre-migration)
  // fall back to the legacy inline fire — never both.
  const emitted = await emitSafe(supabase, {
    orgId: org.orgId, eventType: "case.created",
    aggregateType: "case", aggregateId: String(data.id),
    actorId: org.userId, idempotencyKey: `case-created:${data.id}`,
    payload: {
      subject: data.subject, priority: data.priority,
      contact_id: data.contact_id ?? null,
    },
  });
  if (!emitted) {
    try {
      const svc = await createServiceClient();
      const { fireWorkflows } = await import("@/lib/workflows");
      await fireWorkflows(svc, org.orgId, "case.created", data);
    } catch { /* best-effort, ticket already saved */ }
  }
  revalidatePath("/dashboard/cases");
  redirect(`/dashboard/cases/${data.id}`);
}

export async function updateCaseStatus(id: string, status: string) {
  const org = await ctx();
  const supabase = await createClient();
  const casePath = `/dashboard/cases/${id}`;
  // Shared core with Urbis desk.update_ticket_status: consent-checked
  // customer WhatsApp on resolved/closed/in_progress. Its errors are
  // surfaced, never swallowed into a silent "success".
  let result;
  try {
    result = await updateTicketStatusCore(supabase, {
      orgId: org.orgId, orgName: org.orgName, caseId: id, status,
    });
  } catch (err) {
    back(casePath, "error",
      `Could not update ticket status: ${err instanceof Error ? err.message : "unknown error"} The ticket was NOT changed.`);
  }
  // The core's update can match zero rows under RLS without erroring —
  // verify the saved status before claiming success or emitting.
  const { data: saved, error: verifyError } = await supabase
    .from("cases").select("status").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (verifyError || !saved || saved.status !== status) {
    back(casePath, "error",
      `Ticket status was NOT changed to ${status.replace("_", " ")}` +
      (verifyError ? `: ${verifyError.message}` : " (record not found, or your role cannot change it)."));
  }
  if (result && result.previousStatus !== status) {
    await emitSafe(supabase, {
      orgId: org.orgId, eventType: "case.status_changed",
      aggregateType: "case", aggregateId: id, actorId: org.userId,
      payload: {
        status, previous_status: result.previousStatus,
        contact_id: result.ticket.contact_id ?? null,
      },
    });
  }
  revalidatePath("/dashboard/cases");
  revalidatePath(casePath);
  back(casePath, "done", `Ticket marked ${status.replace("_", " ")}.`);
}

/* ============================== WORKFLOWS ============================== */
/* Canonical workflow creation/toggle: createWorkflowFromBuilder /
   setWorkflowActive / installWorkflowRecipe (depth3-actions.ts).
   The old createWorkflow/toggleWorkflow copies here had no UI
   references and were retired in the Phase 8 dedupe. */

export async function deleteWorkflow(id: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/automation", "error", "Only owners, admins and managers can delete workflows. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("workflows").delete().eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete workflow");
  if (failure) back("/dashboard/automation", "error", `${failure} The workflow was NOT deleted.`);
  revalidatePath("/dashboard/automation");
  back("/dashboard/automation", "done", "Workflow deleted.");
}

/* ============================ WHATSAPP & EMAIL ========================= */

export async function sendWhatsAppMessage(formData: FormData) {
  const org = await ctx();
  const to = normalizePhone(String(formData.get("to") ?? ""));
  const body = String(formData.get("body") ?? "").trim();
  const relatedType = String(formData.get("related_type") ?? "") || null;
  const relatedId = String(formData.get("related_id") ?? "") || null;
  if (!to || !body) throw new Error("Phone and message are required.");
  const dncClient = await createClient();
  if (await isDoNotContact(dncClient, org.orgId, { relatedType, relatedId, phone: to })) {
    throw new Error(DO_NOT_CONTACT_ERROR);
  }
  const res = await sendWhatsApp({ to, body });
  // Log via the member's own client, not the service client: whatsapp_messages
  // and activities both have member-insert RLS policies, so a missing
  // SUPABASE_SECRET_KEY must never fake-fail a message that already went out
  // (or fake-succeed a failed one — the log insert is best-effort, the
  // real send result below is what the user sees).
  const supabase = await createClient();
  await supabase.from("whatsapp_messages").insert({
    org_id: org.orgId, direction: "outbound", to_phone: to, body,
    status: res.ok ? "sent" : "failed", provider_message_id: res.providerId ?? null,
    related_type: relatedType, related_id: relatedId,
  });
  if (!res.ok) {
    throw new Error(
      res.error === "whatsapp_not_configured"
        ? "WhatsApp is not configured yet — add WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID in Vercel env vars."
        : `WhatsApp failed: ${res.error}`
    );
  }
  await supabase.from("activities").insert({
    org_id: org.orgId, owner_id: org.userId, kind: "whatsapp", subject: "WhatsApp sent",
    body, direction: "outbound", related_type: relatedType, related_id: relatedId,
    completed_at: new Date().toISOString(),
  });
  revalidatePath("/dashboard/whatsapp");
}

export async function sendRecordEmail(formData: FormData) {
  const org = await ctx();
  const to = String(formData.get("to") ?? "").trim();
  const subject = String(formData.get("subject") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const relatedType = String(formData.get("related_type") ?? "") || null;
  const relatedId = String(formData.get("related_id") ?? "") || null;
  if (!to || !subject || !body) throw new Error("To, subject and body are required.");
  const preClient = await createClient();
  if (await isDoNotContact(preClient, org.orgId, { relatedType, relatedId, email: to })) {
    throw new Error(DO_NOT_CONTACT_ERROR);
  }
  // Append the sender's saved signature (Settings → Email signature).
  const { data: sigRow } = await preClient.from("profiles")
    .select("signature, email").eq("id", org.userId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const signature = (sigRow as { signature?: string | null } | null)?.signature?.trim();
  const fullBody = signature && !body.includes(signature)
    ? `${body}\n\n--\n${signature}` : body;
  const sender = await loadSenderIdentity(preClient, org.orgId, {
    replyTo: (sigRow as { email?: string | null } | null)?.email ?? null,
  });
  const res = await sendEmail({ to, subject, sender,
    html: emailShell(subject, escapeHtml(fullBody).replace(/\n/g, "<br/>"), sender) });
  // Same rule as WhatsApp above: log via the member's own client, never the
  // service client, so a missing SUPABASE_SECRET_KEY cannot fake-fail an
  // email Resend already delivered (email_logs has a member-insert
  // policy in the core migration).
  const supabase = await createClient();
  await supabase.from("email_logs").insert({
    org_id: org.orgId, to_email: to, subject, status: res.ok ? "sent" : "failed",
    provider_id: res.providerId ?? null, related_type: relatedType, related_id: relatedId,
  });
  if (!res.ok) {
    throw new Error(
      res.error === "email_not_configured"
        ? "Email is not configured yet — add RESEND_API_KEY and RESEND_FROM_EMAIL in Vercel env vars."
        : `Email failed: ${res.error}`
    );
  }
  await supabase.from("activities").insert({
    org_id: org.orgId, owner_id: org.userId, kind: "email", subject,
    body: fullBody, direction: "outbound", related_type: relatedType, related_id: relatedId,
    completed_at: new Date().toISOString(),
  });
  revalidatePath("/dashboard/activities");
}

/* ================================ TEAM ================================= */

/** Absolute base URL for links inside emails (Vercel host or env override). */
async function appBaseUrl(): Promise<string> {
  const envUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "");
  if (envUrl) return envUrl;
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
    const proto = h.get("x-forwarded-proto") ?? "https";
    if (host) return `${proto}://${host}`;
  } catch {
    /* fall through */
  }
  return "";
}

/**
 * Invite by email. Works whether or not the person has an account:
 * the email links to /invite/[token]; a new user signs up (with the invited
 * email) and lands back on the invite to accept, an existing user accepts
 * directly. A pending invite is reused instead of duplicated.
 */
export async function createInvite(formData: FormData) {
  const org = await ctx();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = String(formData.get("role") ?? "rep");
  if (!isValidEmail(email)) throw new Error("A valid email address is required.");
  const roleError = inviteRoleError(org.role, role);
  if (roleError) throw new Error(roleError);

  const supabase = await createClient();

  // Already a member?
  const { data: profile } = await supabase
    .from("profiles")
    .select("id")
    .eq("email", email)
    .maybeSingle();
  if (profile) {
    const { data: existing } = await supabase
      .from("organization_members")
      .select("id")
      .eq("org_id", org.orgId)
      .eq("profile_id", profile.id)
      .maybeSingle();
    if (existing) throw new Error("That person is already a member of this workspace.");
  }

  // Plan seat limit: members + live pending invites count as seats.
  const plan = planById(org.effectivePlan);
  const [{ count: memberCount }, { count: pendingCount }] = await Promise.all([
    supabase.from("organization_members").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
    supabase.from("organization_invites").select("id", { count: "exact", head: true })
      .eq("org_id", org.orgId).is("accepted_at", null).is("revoked_at", null)
      .gt("expires_at", new Date().toISOString()).neq("email", email),
  ]);
  if ((memberCount ?? 0) + (pendingCount ?? 0) >= plan.seats) {
    throw new Error(
      `Your ${plan.name} plan includes ${plan.seats} seats and they are all in use. Upgrade in Billing to invite more people.`
    );
  }

  // Fresh token every time; any older pending invite for this email is
  // revoked so only the newest link works. Only the hash is stored.
  const revoked = await supabase
    .from("organization_invites")
    .update({ revoked_at: new Date().toISOString() })
    .eq("org_id", org.orgId)
    .eq("email", email)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .select("id");
  if (revoked.error)
    throw new Error(`Could not revoke the previous invite for ${email}: ${revoked.error.message} No new invite was created.`);
  const token = generateInviteToken();
  const { error } = await supabase.from("organization_invites").insert({
    org_id: org.orgId, email, role,
    token_hash: hashInviteToken(token), invited_by: org.userId,
  });
  if (error) throw new Error(error.message);

  // Email the invite (Resend only).
  const base = await appBaseUrl();
  const link = base ? `${base}/invite/${token}` : `/invite/${token}`;
  if (isEmailConfigured()) {
    const res = await sendEmail({
      to: email,
      subject: `You've been invited to join ${org.orgName} on YourBizz`,
      html: emailShell(
        `Join ${org.orgName} on YourBizz`,
        `<p>You've been invited to join <b>${escapeHtml(org.orgName)}</b> as <b>${escapeHtml(role)}</b>.</p>
         <p><a href="${link}" style="display:inline-block;background:#176b3a;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:700">Accept invite</a></p>
         <p style="font-size:13px">Or paste this link: ${link}</p>
         <p style="font-size:13px">No account yet? Sign up with this exact email address and you'll land back here to accept. The link expires in 7 days.</p>`
      ),
    });
    await supabase.from("email_logs").insert({
      org_id: org.orgId, to_email: email,
      subject: `Invite to join ${org.orgName}`,
      status: res.ok ? "sent" : "failed",
      provider_id: res.providerId ?? null,
    });
    if (!res.ok) {
      revalidatePath("/dashboard/team");
      throw new Error(
        `Invite saved for ${email}, but the invite email failed to send (${res.error ?? "unknown error"}). Use Resend on the pending invite to try again.`);
    }
  } else {
    revalidatePath("/dashboard/team");
    throw new Error(
      `Invite saved for ${email}, but email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL), so no invite email was sent. Configure Resend, then use Resend on the pending invite.`);
  }
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", `Invite sent to ${email}.`);
}

/** Revoke a pending invite (owner/admin). A revoked link can never be accepted. */
export async function revokeInvite(inviteId: string) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only the owner or an admin can revoke invites.");
  const supabase = await createClient();
  const result = await supabase
    .from("organization_invites")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", inviteId)
    .eq("org_id", org.orgId)
    .is("accepted_at", null)
    .select("id");
  const failure = writeError(result, "Could not revoke invite");
  if (failure) back("/dashboard/team", "error", `${failure} The invite was NOT revoked.`);
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", "Invite revoked.");
}

/** Resend a live pending invite email (owner/admin). Expired/revoked invites are not resent — create a fresh one instead. */
export async function resendInvite(inviteId: string) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only the owner or an admin can resend invites.");
  const supabase = await createClient();
  const { data: invite } = await supabase
    .from("organization_invites")
    .select("id, email, role, expires_at, accepted_at, revoked_at")
    .eq("id", inviteId)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!invite || invite.accepted_at || invite.revoked_at) throw new Error("That invite is no longer pending.");
  if (new Date(invite.expires_at).getTime() < Date.now()) throw new Error("That invite has expired — create a fresh invite instead.");
  if (!isEmailConfigured()) throw new Error("Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL). Configure Resend, then resend — invite links are stored hashed and cannot be shown again.");
  // Rotate the token: the old link stops working, a fresh 7-day link goes out.
  const token = generateInviteToken();
  const rotated = await supabase
    .from("organization_invites")
    .update({
      token_hash: hashInviteToken(token),
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    })
    .eq("id", invite.id)
    .eq("org_id", org.orgId)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .select("id");
  const rotateFailure = writeError(rotated, "Could not rotate the invite link");
  if (rotateFailure) throw new Error(`${rotateFailure} No invite email was sent.`);
  const base = await appBaseUrl();
  const link = base ? `${base}/invite/${token}` : `/invite/${token}`;
  const res = await sendEmail({
    to: invite.email,
    subject: `Reminder: you've been invited to join ${org.orgName} on YourBizz`,
    html: emailShell(
      `Join ${org.orgName} on YourBizz`,
      `<p>This is a reminder of your invite to join <b>${escapeHtml(org.orgName)}</b> as <b>${escapeHtml(invite.role)}</b>.</p>
       <p><a href="${link}" style="display:inline-block;background:#176b3a;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:700">Accept invite</a></p>
       <p style="font-size:13px">Or paste this link: ${link}</p>`,
    ),
  });
  await supabase.from("email_logs").insert({
    org_id: org.orgId, to_email: invite.email,
    subject: `Invite reminder to join ${org.orgName}`,
    status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
  });
  if (!res.ok) throw new Error(res.error ?? "Could not resend the invite.");
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", `Invite resent to ${invite.email}.`);
}

/** Change a member's role. Same strict rules as invites: owner is never changed here, only the owner can grant admin, admins cannot touch owners/admins. */
export async function changeMemberRole(memberId: string, formData: FormData) {
  const org = await ctx();
  const targetRole = String(formData.get("role") ?? "");
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only the owner or an admin can change roles.");
  const roleError = inviteRoleError(org.role, targetRole);
  if (roleError) throw new Error(roleError);
  const supabase = await createClient();
  const { data: target } = await supabase
    .from("organization_members")
    .select("id, role, profile_id")
    .eq("id", memberId)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!target) throw new Error("Member not found.");
  if (target.role === "owner") throw new Error("The workspace owner cannot be changed by role assignment — use ownership transfer instead.");
  if (org.role === "admin" && !["manager", "rep", "viewer"].includes(target.role)) {
    throw new Error("Admins can only change managers, reps and viewers.");
  }
  const result = await supabase
    .from("organization_members")
    .update({ role: targetRole })
    .eq("id", memberId)
    .eq("org_id", org.orgId)
    .select("id");
  const failure = writeError(result, "Could not change role");
  if (failure) back("/dashboard/team", "error", `${failure} The role was NOT changed.`);
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", `Role changed to ${targetRole}.`);
}

/**
 * Transfer ownership to an existing member (owner only). The old owner
 * becomes admin so the workspace is never left without an admin, and the
 * transfer is audited best-effort (a missing service key must not undo it).
 */
export async function transferOwnership(memberId: string) {
  const org = await ctx();
  if (org.role !== "owner") throw new Error("Only the workspace owner can transfer ownership.");
  const supabase = await createClient();
  const { data: target } = await supabase
    .from("organization_members")
    .select("id, role, profile_id")
    .eq("id", memberId)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!target) throw new Error("Member not found.");
  if (target.profile_id === org.userId) throw new Error("You already own this workspace.");
  if (target.role === "owner") throw new Error("That member is already an owner.");
  const promoted = await supabase
    .from("organization_members")
    .update({ role: "owner" })
    .eq("id", memberId)
    .eq("org_id", org.orgId)
    .select("id");
  const promoteFailure = writeError(promoted, "Could not transfer ownership");
  if (promoteFailure) back("/dashboard/team", "error", `${promoteFailure} Ownership was NOT transferred.`);
  const demoted = await supabase
    .from("organization_members")
    .update({ role: "admin" })
    .eq("org_id", org.orgId)
    .eq("profile_id", org.userId)
    .eq("role", "owner")
    .select("id");
  const demoteFailure = writeError(demoted, "New owner saved, but your own role could not be changed to admin");
  if (demoteFailure)
    back("/dashboard/team", "error",
      `${demoteFailure} The workspace now has two owners — the new owner should set your role to admin.`);

  try {
    const svc = await createServiceClient();
    await logAudit(svc, {
      orgId: org.orgId, actorId: org.userId, action: "ownership.transferred",
      targetType: "organization_member", targetId: target.profile_id,
      detail: { from: org.userId, to: target.profile_id },
    });
  } catch {
    /* audit is best-effort; the transfer itself already succeeded */
  }
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", "Ownership transferred. You are now an admin.");
}

/** Strict removal: owners are never removed; admins can only remove non-admins. */
export async function removeMember(memberId: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: target } = await supabase
    .from("organization_members")
    .select("id, role, profile_id")
    .eq("id", memberId)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!target) throw new Error("Member not found.");
  if (target.role === "owner") {
    throw new Error("The workspace owner cannot be removed.");
  }
  if (org.role === "owner") {
    if (target.profile_id === org.userId) {
      // Last-owner guard: an owner may leave only if another owner exists.
      const { count } = await supabase
        .from("organization_members")
        .select("id", { count: "exact", head: true })
        .eq("org_id", org.orgId)
        .eq("role", "owner");
      if ((count ?? 0) <= 1) {
        throw new Error("You are the only owner — invite another owner first, or keep this workspace.");
      }
    }
  } else if (org.role === "admin") {
    if (!["manager", "rep", "viewer"].includes(target.role)) {
      throw new Error("Admins can only remove managers, reps and viewers.");
    }
  } else {
    throw new Error("Only the owner or an admin can remove members.");
  }
  const result = await supabase
    .from("organization_members")
    .delete()
    .eq("id", memberId)
    .eq("org_id", org.orgId)
    .select("id");
  const failure = writeError(result, "Could not remove member");
  if (failure) back("/dashboard/team", "error", `${failure} The member was NOT removed.`);
  revalidatePath("/dashboard/team");
  back("/dashboard/team", "done", "Member removed.");
}

/** Switch the active workspace (cookie honored only for real memberships). */
export async function switchWorkspace(orgId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: membership } = await supabase
    .from("organization_members")
    .select("id")
    .eq("profile_id", user.id)
    .eq("org_id", orgId)
    .maybeSingle();
  if (!membership) throw new Error("You are not a member of that workspace.");
  const { cookies } = await import("next/headers");
  (await cookies()).set("yourbizz_org_id", orgId, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  redirect("/dashboard");
}

/* =============================== SETTINGS ============================== */

export async function updateOrgName(formData: FormData) {
  const org = await ctx();
  if (org.role !== "owner") throw new Error("Only the workspace owner can rename it.");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) redirect("/dashboard/settings?error=" + encodeURIComponent("Workspace name cannot be blank."));
  const supabase = await createClient();
  const result = await supabase
    .from("organizations")
    .update({ name: name.slice(0, 120) })
    .eq("id", org.orgId)
    .select("id");
  const failure = writeError(result, "Could not rename workspace");
  if (failure) redirect("/dashboard/settings?error=" + encodeURIComponent(`${failure} The workspace was NOT renamed.`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent("Workspace renamed."));
}

export async function updateProfile(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase
    .from("profiles")
    .update({ full_name: String(formData.get("full_name") ?? "").trim().slice(0, 120) || null })
    .eq("id", org.userId)
    .select("id");
  const failure = writeError(result, "Could not save profile");
  if (failure) redirect("/dashboard/settings?error=" + encodeURIComponent(`${failure} Your profile was NOT saved.`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent("Profile saved."));
}

/** Recompute a deal's win probability from live signals (AI engine). */
export async function refreshDealProbability(id: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: deal } = await supabase
    .from("deals")
    .select("*")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!deal) back(`/dashboard/deals/${id}`, "error", "Deal not found. Probability was NOT refreshed.");
  const { data: stageRow } = await supabase
    .from("deal_stages")
    .select("probability_default")
    .eq("org_id", org.orgId)
    .eq("name", deal.stage)
    .maybeSingle();
  const { data: acts } = await supabase
    .from("activities")
    .select("created_at")
    .eq("org_id", org.orgId)
    .eq("related_type", "deal")
    .eq("related_id", id)
    .order("created_at", { ascending: false })
    .limit(1);
  const lastAct = acts?.[0]?.created_at as string | undefined;
  const { probability } = winProbability({
    stageProbability: stageRow?.probability_default ?? deal.probability,
    amountPaise: deal.amount_paise,
    daysOpen: Math.floor((Date.now() - new Date(deal.created_at).getTime()) / 86400000),
    daysSinceActivity: lastAct ? Math.floor((Date.now() - new Date(lastAct).getTime()) / 86400000) : null,
    expectedClosePassed: deal.expected_close_date ? new Date(deal.expected_close_date).getTime() < Date.now() : false,
    hasContact: !!deal.contact_id,
    hasAccount: !!deal.account_id,
  });
  const result = await supabase.from("deals").update({ probability })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not refresh win probability");
  if (failure) back(`/dashboard/deals/${id}`, "error", `${failure} The probability was NOT changed.`);
  revalidatePath("/dashboard/deals");
  revalidatePath(`/dashboard/deals/${id}`);
  back(`/dashboard/deals/${id}`, "done", `Win probability refreshed to ${probability}%.`);
}

/* ===================== APPOINTMENTS & TEAM WIKI ======================
 * Create lives in batch5-actions; edit/cancel/delete live here with
 * the other core CRUD. Both tables are can_edit_org (managers+) in
 * RLS, so the app layer gates the same way and every write is
 * checked (0 rows = error banner, never false success). */

export async function updateAppointment(id: string, formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/calendar", "error", "Only owners, admins and managers can change appointments. Nothing was changed.");
  const customer = String(formData.get("customer_name") ?? "").trim().slice(0, 160);
  const startsAt = String(formData.get("starts_at") ?? "");
  const status = String(formData.get("status") ?? "booked");
  if (!customer) back("/dashboard/calendar", "error", "Customer name is required. Nothing was changed.");
  if (!startsAt || Number.isNaN(new Date(startsAt).getTime()))
    back("/dashboard/calendar", "error", "Appointment date/time is not valid. Nothing was changed.");
  const email = String(formData.get("email") ?? "").trim().slice(0, 254) || null;
  if (email && !isValidEmail(email))
    back("/dashboard/calendar", "error", "That email is not valid. Nothing was changed.");
  const supabase = await createClient();
  const startsISO = new Date(startsAt).toISOString();
  const duration = Math.min(1440, Math.max(5,
    Number(formData.get("duration_minutes")) || 30));
  const assigneeId = String(formData.get("assignee_id") ?? "").trim().slice(0, 60) || null;
  const nextStatus = ["booked", "done", "no_show", "cancelled"].includes(status) ? status : "booked";
  // Conflict check on edit too (Phase 3-B), excluding itself.
  if (nextStatus === "booked" && formData.get("allow_conflict") !== "on") {
    const { data: existing } = await supabase.from("appointments")
      .select("id, customer_name, starts_at, ends_at, status, assignee_id")
      .eq("org_id", org.orgId)
      .gte("starts_at", new Date(new Date(startsISO).getTime() - 86400000).toISOString())
      .lte("starts_at", appointmentEnd(startsISO, duration)).limit(200)
      .then((r) => r, () => ({ data: null }));
    const conflicts = findAppointmentConflicts(existing ?? [], {
      startsAt: startsISO, endsAt: appointmentEnd(startsISO, duration),
      assigneeId, excludeId: id,
    });
    if (conflicts.length)
      back("/dashboard/calendar", "error",
        `Clashes with ${conflicts[0].customer_name ?? "another appointment"}. Pick another time/assignee, or tick 'book anyway'. Nothing was changed.`);
  }
  const baseUpdate = {
    customer_name: customer,
    phone: String(formData.get("phone") ?? "").trim().slice(0, 30) || null,
    email,
    service: String(formData.get("service") ?? "").trim().slice(0, 200) || null,
    starts_at: startsISO,
    status: nextStatus,
  };
  let result = await supabase.from("appointments").update({
    ...baseUpdate, ends_at: appointmentEnd(startsISO, duration),
    duration_minutes: duration, assignee_id: assigneeId,
  }).eq("id", id).eq("org_id", org.orgId).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error && /duration|assignee|ends_at|column|schema cache|pre-migration/i.test(result.error.message))
    result = await supabase.from("appointments").update(baseUpdate)
      .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not update appointment");
  if (failure) back("/dashboard/calendar", "error", `${failure} The appointment was NOT changed.`);
  revalidatePath("/dashboard/calendar");
  back("/dashboard/calendar", "done", "Appointment updated.");
}

export async function cancelAppointment(id: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/calendar", "error", "Only owners, admins and managers can cancel appointments. Nothing was changed.");
  const supabase = await createClient();
  const result = await supabase.from("appointments")
    .update({ status: "cancelled" })
    .eq("id", id).eq("org_id", org.orgId).neq("status", "cancelled").select("id");
  const failure = writeError(result, "Could not cancel appointment");
  if (failure) back("/dashboard/calendar", "error", `${failure} The appointment was NOT cancelled (it may already be cancelled).`);
  revalidatePath("/dashboard/calendar");
  back("/dashboard/calendar", "done", "Appointment cancelled.");
}

export async function updateWikiPage(id: string, formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/help-internal", "error", "Only owners, admins and managers can edit wiki pages. Nothing was changed.");
  const title = String(formData.get("title") ?? "").trim().slice(0, 200);
  if (!title) back("/dashboard/help-internal", "error", "Wiki page title is required. Nothing was changed.");
  const supabase = await createClient();
  const body = String(formData.get("body") ?? "").trim().slice(0, 20000) || null;
  const parentId = String(formData.get("parent_id") ?? "").trim().slice(0, 60) || null;
  if (parentId === id)
    back("/dashboard/help-internal", "error", "A wiki page cannot be its own parent. Nothing was changed.");
  // Snapshot the previous version first (Phase 3-B history).
  const { data: current } = await supabase.from("wiki_pages")
    .select("title, body").eq("id", id).eq("org_id", org.orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (current && (current.title !== title || (current.body ?? null) !== body))
    await supabase.from("wiki_page_versions").insert({
      org_id: org.orgId, page_id: id,
      title: current.title, body: current.body, edited_by: org.userId,
    }).then(() => undefined, () => undefined);
  let result = await supabase.from("wiki_pages").update({
    title, body, parent_id: parentId,
    tags: String(formData.get("tags") ?? "").trim().slice(0, 200) || null,
    updated_at: new Date().toISOString(),
  }).eq("id", id).eq("org_id", org.orgId).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (result.error && /parent_id|tags|updated_at|column|schema cache|pre-migration/i.test(result.error.message))
    result = await supabase.from("wiki_pages").update({ title, body })
      .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not update wiki page");
  if (failure) back("/dashboard/help-internal", "error", `${failure} The wiki page was NOT changed.`);
  revalidatePath("/dashboard/help-internal");
  back("/dashboard/help-internal", "done", "Wiki page updated.");
}

export async function deleteWikiPage(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/help-internal", "error", "You don't have permission to delete wiki pages. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("wiki_pages").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete wiki page");
  if (failure) back("/dashboard/help-internal", "error", `${failure} The wiki page was NOT deleted.`);
  revalidatePath("/dashboard/help-internal");
  back("/dashboard/help-internal", "done", "Wiki page deleted.");
}
