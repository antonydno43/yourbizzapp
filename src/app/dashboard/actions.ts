"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete, inviteRoleError } from "@/lib/org";
import { scoreLead, winProbability } from "@/lib/ai-engine";
import { afterMutation } from "@/lib/workflows";
import { sendWhatsApp, normalizePhone, isWhatsAppConfigured } from "@/lib/whatsapp";
import { sendEmail, emailShell, isEmailConfigured } from "@/lib/email";
import { generateInviteToken, hashInviteToken } from "@/lib/invite-token";
import { logAudit } from "@/lib/audit";
import { planById } from "@/lib/plans";
import { escapeHtml, isValidEmail } from "@/lib/security";
import { isDoNotContact, DO_NOT_CONTACT_ERROR } from "@/lib/do-not-contact";
import { createTicketCore, updateTicketStatusCore } from "@/lib/desk-ticket";
import { emitSafe } from "@/lib/integration/emit";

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

function num(v: FormDataEntryValue | null, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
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
  const { score, band } = scoreLead({
    source, status: "new", hasEmail: !!email, hasPhone: !!phone, hasCompany: !!company,
    daysSinceCreated: 0, activityCount: 0, lastActivityDaysAgo: null,
  });
  const { data, error } = await supabase
    .from("leads")
    .insert({
      org_id: org.orgId, owner_id: org.userId, first_name: first, last_name: last,
      company, email, phone, source, rating: band, score,
    })
    .select("id, first_name, last_name, email, phone, source, status, owner_id")
    .single();
  if (error) throw new Error(error.message);
  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: "lead.created", targetType: "lead",
    targetId: data.id, event: "lead.created", record: data as unknown as Record<string, unknown>,
  });
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads");
}

export async function updateLead(id: string, formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const status = String(formData.get("status") ?? "new");
  const { data: lead } = await supabase
    .from("leads")
    .select("source, email, phone, company, created_at")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single();
  const { score, band } = scoreLead({
    source: String(formData.get("source") ?? lead?.source ?? "website"),
    status,
    hasEmail: !!String(formData.get("email") ?? lead?.email ?? ""),
    hasPhone: !!String(formData.get("phone") ?? lead?.phone ?? ""),
    hasCompany: !!String(formData.get("company") ?? lead?.company ?? ""),
    daysSinceCreated: lead ? Math.floor((Date.now() - new Date(lead.created_at).getTime()) / 86400000) : 0,
    activityCount: 0, lastActivityDaysAgo: null,
  });
  const { error } = await supabase
    .from("leads")
    .update({
      first_name: String(formData.get("first_name") ?? "").trim(),
      last_name: String(formData.get("last_name") ?? "").trim(),
      company: String(formData.get("company") ?? "").trim() || null,
      email: String(formData.get("email") ?? "").trim() || null,
      phone: String(formData.get("phone") ?? "").trim() || null,
      source: String(formData.get("source") ?? "website"),
      status, rating: band, score,
    })
    .eq("id", id)
    .eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  await afterMutationSafe({ orgId: org.orgId, actorId: org.userId, action: "lead.updated", targetType: "lead", targetId: id });
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads");
}

export async function deleteLead(id: string) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("You don't have permission to delete.");
  const supabase = await createClient();
  const { error } = await supabase.from("leads").delete().eq("id", id).eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads?done=" + encodeURIComponent("Lead deleted."));
}

/** Convert a lead into contact + account (+ optional deal). */
export async function convertLead(id: string, formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: lead } = await supabase
    .from("leads")
    .select("*")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single();
  if (!lead) throw new Error("Lead not found.");
  if (lead.status === "converted") throw new Error("Lead is already converted.");

  let accountId: string | null = null;
  if (lead.company) {
    const { data: account } = await supabase
      .from("accounts")
      .insert({ org_id: org.orgId, owner_id: org.userId, name: lead.company, type: "customer" })
      .select("id")
      .single();
    accountId = account?.id ?? null;
  }
  const { data: contact } = await supabase
    .from("contacts")
    .insert({
      org_id: org.orgId, owner_id: org.userId, account_id: accountId,
      first_name: lead.first_name, last_name: lead.last_name,
      email: lead.email, phone: lead.phone, lifecycle_stage: "customer",
    })
    .select("id")
    .single();
  if (!contact) throw new Error("Could not create contact.");

  const makeDeal = formData.get("make_deal") === "on";
  let dealId: string | null = null;
  if (makeDeal) {
    const { data: deal } = await supabase
      .from("deals")
      .insert({
        org_id: org.orgId, owner_id: org.userId, account_id: accountId, contact_id: contact.id,
        title: `${lead.company ?? lead.last_name} — New deal`,
        stage: "Qualification", amount_paise: Math.round(num(formData.get("amount_rupees")) * 100),
        probability: 10,
      })
      .select("id")
      .single();
    dealId = deal?.id ?? null;
  }

  await supabase
    .from("leads")
    .update({ status: "converted", converted_contact_id: contact.id, converted_account_id: accountId })
    .eq("id", id);

  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: "lead.converted", targetType: "lead",
    targetId: id, detail: { contact_id: contact.id, account_id: accountId, deal_id: dealId },
  });
  revalidatePath("/dashboard/leads");
  redirect(dealId ? `/dashboard/deals/${dealId}` : `/dashboard/contacts/${contact.id}`);
}

/* ============================== CONTACTS =============================== */

export async function createContact(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("contacts").insert({
    org_id: org.orgId, owner_id: org.userId,
    first_name: String(formData.get("first_name") ?? "").trim(),
    last_name: String(formData.get("last_name") ?? "").trim(),
    email: String(formData.get("email") ?? "").trim() || null,
    phone: String(formData.get("phone") ?? "").trim() || null,
    title: String(formData.get("title") ?? "").trim() || null,
    account_id: String(formData.get("account_id") ?? "") || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/contacts");
  redirect("/dashboard/contacts");
}

export async function deleteContact(id: string) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("contacts").delete().eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/contacts");
  redirect("/dashboard/contacts?done=" + encodeURIComponent("Contact deleted."));
}

/* ============================== ACCOUNTS =============================== */

export async function createAccount(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("accounts").insert({
    org_id: org.orgId, owner_id: org.userId,
    name: String(formData.get("name") ?? "").trim(),
    type: String(formData.get("type") ?? "prospect"),
    industry: String(formData.get("industry") ?? "").trim() || null,
    website: String(formData.get("website") ?? "").trim() || null,
    phone: String(formData.get("phone") ?? "").trim() || null,
    billing_city: String(formData.get("billing_city") ?? "").trim() || null,
    billing_country: String(formData.get("billing_country") ?? "").trim() || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/accounts");
  redirect("/dashboard/accounts");
}

export async function deleteAccount(id: string) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("accounts").delete().eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/accounts");
  redirect("/dashboard/accounts?done=" + encodeURIComponent("Account deleted."));
}

/* ================================ DEALS ================================ */

export async function createDeal(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const stage = String(formData.get("stage") ?? "Qualification");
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
      account_id: String(formData.get("account_id") ?? "") || null,
      contact_id: String(formData.get("contact_id") ?? "") || null,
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
      account_id: String(formData.get("account_id") ?? "") || null,
      contact_id: String(formData.get("contact_id") ?? "") || null,
      stage,
      amount_paise: Math.round(num(formData.get("amount_rupees")) * 100),
      probability: stageRow?.probability_default ?? 10,
      expected_close_date: String(formData.get("expected_close_date") ?? "") || null,
    }).select("id, title, stage, amount_paise, owner_id").single();
    if (retry.error || !retry.data) throw new Error(retry.error?.message ?? "Could not create deal.");
    await afterMutationSafe({
      orgId: org.orgId, actorId: org.userId, action: "deal.created", targetType: "deal",
      targetId: retry.data.id, event: "deal.created",
      record: retry.data as unknown as Record<string, unknown>,
    });
    revalidatePath("/dashboard/deals");
    redirect("/dashboard/deals");
  }
  if (error || !data) throw new Error(error?.message ?? "Could not create deal.");
  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: "deal.created", targetType: "deal",
    targetId: data.id, event: "deal.created", record: data as unknown as Record<string, unknown>,
  });
  revalidatePath("/dashboard/deals");
  redirect(pipelineId ? `/dashboard/deals?pipeline=${pipelineId}` : "/dashboard/deals");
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
  const { error: updateError } = await supabase.from("deals")
    .update(update).eq("id", id).eq("org_id", org.orgId);
  if (updateError) {
    // Pre-migration fallback (forecast_category column may not exist yet).
    await supabase.from("deals").update({ stage, probability })
      .eq("id", id).eq("org_id", org.orgId);
  }

  const event = stageInfo?.is_closed_won
    ? "deal.won"
    : stageInfo?.is_closed_lost
      ? "deal.lost"
      : "deal.stage_changed";
  await afterMutationSafe({
    orgId: org.orgId, actorId: org.userId, action: `deal.${event.split(".")[1]}`,
    targetType: "deal", targetId: id, event,
    record: { ...dealRow, stage, probability },
  });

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
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("deals").delete().eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/deals");
  redirect("/dashboard/deals?done=" + encodeURIComponent("Deal deleted."));
}

/* ========================== TASKS & ACTIVITIES ========================= */

export async function createTask(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("tasks").insert({
    org_id: org.orgId, owner_id: org.userId,
    title: String(formData.get("title") ?? "").trim(),
    description: String(formData.get("description") ?? "").trim() || null,
    due_at: String(formData.get("due_at") ?? "") || null,
    priority: String(formData.get("priority") ?? "medium"),
    related_type: String(formData.get("related_type") ?? "") || null,
    related_id: String(formData.get("related_id") ?? "") || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/tasks");
  redirect("/dashboard/tasks");
}

export async function toggleTask(id: string, done: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  await supabase
    .from("tasks")
    .update({ status: done ? "done" : "open" })
    .eq("id", id)
    .eq("org_id", org.orgId);
  revalidatePath("/dashboard/tasks");
}

export async function logActivity(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("activities").insert({
    org_id: org.orgId, owner_id: org.userId,
    kind: String(formData.get("kind") ?? "note"),
    subject: String(formData.get("subject") ?? "").trim(),
    body: String(formData.get("body") ?? "").trim() || null,
    related_type: String(formData.get("related_type") ?? "") || null,
    related_id: String(formData.get("related_id") ?? "") || null,
    completed_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/activities");
  redirect("/dashboard/activities");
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
  const { error } = await supabase.from("products").insert({
    org_id: org.orgId,
    name: String(formData.get("name") ?? "").trim(),
    sku: String(formData.get("sku") ?? "").trim() || null,
    price_paise: Math.round(num(formData.get("price_rupees")) * 100),
    description: String(formData.get("description") ?? "").trim() || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/products");
  redirect("/dashboard/products");
}

/* =============================== QUOTES ================================ */

export async function createQuote(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: quote, error } = await supabase
    .from("quotes")
    .insert({
      org_id: org.orgId, owner_id: org.userId,
      deal_id: String(formData.get("deal_id") ?? "") || null,
      account_id: String(formData.get("account_id") ?? "") || null,
      contact_id: String(formData.get("contact_id") ?? "") || null,
      valid_until: String(formData.get("valid_until") ?? "") || null,
      notes: String(formData.get("notes") ?? "").trim() || null,
    })
    .select("id")
    .single();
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
  const supabase = await createClient();
  await supabase.from("quotes").update({ status }).eq("id", id).eq("org_id", org.orgId);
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
}

/* ============================== CAMPAIGNS ============================== */

export async function createCampaign(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("campaigns").insert({
    org_id: org.orgId,
    name: String(formData.get("name") ?? "").trim(),
    type: String(formData.get("type") ?? "email"),
    status: String(formData.get("status") ?? "planned"),
    start_date: String(formData.get("start_date") ?? "") || null,
    end_date: String(formData.get("end_date") ?? "") || null,
    budget_paise: Math.round(num(formData.get("budget_rupees")) * 100),
    subject_b: String(formData.get("subject_b") ?? "").trim() || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/campaigns");
  redirect("/dashboard/campaigns");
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
  // Shared core with Urbis desk.update_ticket_status: consent-checked
  // customer WhatsApp on resolved/closed/in_progress.
  const result = await updateTicketStatusCore(supabase, {
    orgId: org.orgId, orgName: org.orgName, caseId: id, status,
  }).catch(() => null);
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
}

/* ============================== WORKFLOWS ============================== */

export async function createWorkflow(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only managers and above can create workflows.");
  const supabase = await createClient();
  const actions: { type: string; [k: string]: unknown }[] =
    JSON.parse(String(formData.get("actions") ?? "[]"));
  const { error } = await supabase.from("workflows").insert({
    org_id: org.orgId,
    name: String(formData.get("name") ?? "").trim(),
    trigger_event: String(formData.get("trigger_event") ?? "lead.created"),
    conditions: JSON.parse(String(formData.get("conditions") ?? "{}")),
    actions,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/automation");
  redirect("/dashboard/automation");
}

export async function toggleWorkflow(id: string, active: boolean) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("workflows").update({ is_active: active }).eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/automation");
}

export async function deleteWorkflow(id: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("workflows").delete().eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/automation");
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
    .select("signature").eq("id", org.userId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const signature = (sigRow as { signature?: string | null } | null)?.signature?.trim();
  const fullBody = signature && !body.includes(signature)
    ? `${body}\n\n--\n${signature}` : body;
  const res = await sendEmail({ to, subject, html: emailShell(subject, escapeHtml(fullBody).replace(/\n/g, "<br/>")) });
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
  await supabase
    .from("organization_invites")
    .update({ revoked_at: new Date().toISOString() })
    .eq("org_id", org.orgId)
    .eq("email", email)
    .is("accepted_at", null)
    .is("revoked_at", null);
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
         <p><a href="${link}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:700">Accept invite</a></p>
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
}

/** Revoke a pending invite (owner/admin). A revoked link can never be accepted. */
export async function revokeInvite(inviteId: string) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only the owner or an admin can revoke invites.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("organization_invites")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", inviteId)
    .eq("org_id", org.orgId)
    .is("accepted_at", null);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/team");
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
  const { error: rotateError } = await supabase
    .from("organization_invites")
    .update({
      token_hash: hashInviteToken(token),
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    })
    .eq("id", invite.id)
    .eq("org_id", org.orgId);
  if (rotateError) throw new Error(rotateError.message);
  const base = await appBaseUrl();
  const link = base ? `${base}/invite/${token}` : `/invite/${token}`;
  const res = await sendEmail({
    to: invite.email,
    subject: `Reminder: you've been invited to join ${org.orgName} on YourBizz`,
    html: emailShell(
      `Join ${org.orgName} on YourBizz`,
      `<p>This is a reminder of your invite to join <b>${escapeHtml(org.orgName)}</b> as <b>${escapeHtml(invite.role)}</b>.</p>
       <p><a href="${link}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:700">Accept invite</a></p>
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
  const { error } = await supabase
    .from("organization_members")
    .update({ role: targetRole })
    .eq("id", memberId)
    .eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/team");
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
  const { error: promoteError } = await supabase
    .from("organization_members")
    .update({ role: "owner" })
    .eq("id", memberId)
    .eq("org_id", org.orgId);
  if (promoteError) throw new Error(promoteError.message);
  const { error: demoteError } = await supabase
    .from("organization_members")
    .update({ role: "admin" })
    .eq("org_id", org.orgId)
    .eq("profile_id", org.userId)
    .eq("role", "owner");
  if (demoteError) throw new Error(demoteError.message);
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
  const { error } = await supabase
    .from("organization_members")
    .delete()
    .eq("id", memberId)
    .eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/team");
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
  const { error } = await supabase
    .from("organizations")
    .update({ name })
    .eq("id", org.orgId);
  if (error) redirect("/dashboard/settings?error=" + encodeURIComponent(`Could not rename workspace: ${error.message}`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent("Workspace renamed."));
}

export async function updateProfile(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ full_name: String(formData.get("full_name") ?? "").trim() || null })
    .eq("id", org.userId);
  if (error) redirect("/dashboard/settings?error=" + encodeURIComponent(`Could not save profile: ${error.message}`));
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
  if (!deal) return;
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
  await supabase.from("deals").update({ probability }).eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/deals");
}
