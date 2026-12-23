"use server";

/**
 * Growth batches 1–3 server actions. Every action re-resolves the
 * workspace server-side and writes through the member's own client
 * so RLS remains the final guard. Nothing here duplicates an
 * existing feature — import/export, custom fields, saved views,
 * sample data, payment links, invoice email, WhatsApp templates,
 * sequences and automation presets are all new surface area that
 * extends the existing apps.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { writeFailure as writeError } from "@/lib/write-check";
import { planById } from "@/lib/plans";
import { cleanText, escapeHtml, isValidEmail } from "@/lib/security";
import { parseCsv } from "@/lib/csv";
import {
  importErrorCsv, mappedRow, parseMapping, unmappedHeaders,
  type ImportEntity, type ImportRowError,
} from "@/lib/import-mapping";
import { sendEmail, emailShell, isEmailConfigured } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { sendWhatsApp, normalizePhone, resolveTemplateParams, templatePlaceholderCount } from "@/lib/whatsapp";
import { logAudit } from "@/lib/audit";
import { inr } from "@/lib/utils";
import { isDoNotContact } from "@/lib/do-not-contact";
import { resolveCustomerLink } from "@/lib/crm-lifecycle";
import { emitSafe } from "@/lib/integration/emit";
import {
  IMPORT_EVENT_CAP, createdIdempotencyKey, planImportEvents,
} from "@/lib/integration/events-core";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

/** Redirect back with an honest banner (?done green / ?error red). */
function back(path: string, kind: "done" | "error", message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(message)}`);
}


async function auditSafe(orgId: string, actorId: string, action: string, targetType: string, targetId?: string | null) {
  try {
    const svc = await createServiceClient();
    await logAudit(svc, { orgId, actorId, action, targetType, targetId });
  } catch {
    /* audit must never fake-fail a saved record */
  }
}

/* ================= BATCH 1: CSV IMPORT ================= */

function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "-" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

const IMPORT_EVENTS: Record<ImportEntity, [string, string]> = {
  leads: ["lead.created", "lead"],
  contacts: ["contact.created", "contact"],
  accounts: ["account.created", "account"],
  products: ["product.created", "product"],
};

/**
 * Created events for imported records, capped (IMPORT_EVENT_CAP):
 * a 2,000-row import must not fire 2,000 welcome workflows /
 * webhooks. Returns honest counts for the import banner — capped
 * or failed events are reported, never silently dropped. No
 * inline fallback here: if the outbox is unavailable the banner
 * says events did not fire (firing workflows inline for a bulk
 * import is exactly the spam the cap prevents).
 */
async function emitImportEvents(
  supabase: Awaited<ReturnType<typeof createClient>>,
  org: { orgId: string; userId: string },
  entity: ImportEntity,
  created: Record<string, unknown>[]
): Promise<{ emitted: number; failed: number; capped: number }> {
  const [eventType, aggregateType] = IMPORT_EVENTS[entity];
  const { emit, cappedCount } = planImportEvents(created);
  let emitted = 0, failed = 0;
  for (const row of emit) {
    const id = String(row.id);
    const ok = await emitSafe(supabase, {
      orgId: org.orgId, eventType, aggregateType, aggregateId: id,
      actorId: org.userId,
      idempotencyKey: createdIdempotencyKey(eventType, id),
      payload: {
        via: "csv_import", source: "csv_import",
        email: (row.email as string) ?? null,
        phone: (row.phone as string) ?? null,
        name: (row.name as string) ??
          ([row.first_name, row.last_name].filter(Boolean).join(" ") || null),
        company: (row.company as string) ?? null,
      },
    });
    if (ok) emitted++; else failed++;
  }
  return { emitted, failed, capped: cappedCount };
}

export async function importRecords(formData: FormData) {
  const org = await ctx();
  const entity = cleanText(formData.get("entity"), 20) as ImportEntity;
  if (!["leads", "contacts", "accounts", "products"].includes(entity)) {
    throw new Error("Choose what to import.");
  }
  const csvText = String(formData.get("csv_text") ?? "").slice(0, 2_000_000);
  const rows = parseCsv(csvText);
  if (rows.length < 2) {
    redirect(`/dashboard/import?error=${encodeURIComponent("That file has no data rows. Include a header row plus at least one record.")}`);
  }
  const headers = rows[0];
  const mapping = parseMapping((n) => formData.get(n), entity, headers.length);
  const rawRows = rows.slice(1, 2001);
  const dataRows = rawRows.map((cells) => mappedRow(cells, headers, entity, mapping));
  const ignoredColumns = mapping
    ? unmappedHeaders(headers, mapping) : [];
  const rowErrors: ImportRowError[] = [];
  const skip = (index: number, reason: string) => {
    rowErrors.push({ row: index + 1, reason, cells: rawRows[index] ?? [] });
  };

  const supabase = await createClient();

  // Plan record limit (leads + contacts) applies to people imports.
  if (entity === "leads" || entity === "contacts") {
    const [{ count: leadCount }, { count: contactCount }] = await Promise.all([
      supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
      supabase.from("contacts").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
    ]);
    const limit = planById(org.effectivePlan).records;
    if ((leadCount ?? 0) + (contactCount ?? 0) + dataRows.length > limit) {
      redirect(`/dashboard/import?error=${encodeURIComponent(
        `This import would exceed your plan limit of ${limit.toLocaleString("en-IN")} records. Upgrade in Billing or import fewer rows.`)}`);
    }
  }

  let inserted = 0;
  let skipped = 0;
  const createdRows: Record<string, unknown>[] = [];

  if (entity === "leads" || entity === "contacts") {
    const { data: existing } = await supabase
      .from(entity).select("email").eq("org_id", org.orgId).not("email", "is", null).limit(5000);
    const seen = new Set((existing ?? []).map((r) => (r.email ?? "").toLowerCase()));
    const batch: Record<string, unknown>[] = [];
    for (const [rowIndex, row] of dataRows.entries()) {
      let first = (row.first_name ?? "");
      let last = (row.last_name ?? "");
      if (!first) ({ first, last } = splitName((row.name ?? "")));
      const email = (row.email ?? "").toLowerCase();
      if (!first) { skipped++; skip(rowIndex, "missing name"); continue; }
      if (email && !isValidEmail(email)) { skipped++; skip(rowIndex, `invalid email: ${email}`); continue; }
      if (email && seen.has(email)) { skipped++; skip(rowIndex, `duplicate email: ${email}`); continue; }
      if (email) seen.add(email);
      const base = {
        org_id: org.orgId, owner_id: org.userId,
        first_name: cleanText(first, 80), last_name: cleanText(last || "-", 80),
        email: email || null, phone: cleanText((row.phone ?? ""), 30) || null,
      };
      batch.push(entity === "leads"
        ? { ...base, company: cleanText((row.company ?? ""), 120) || null, source: "other" }
        : { ...base, title: cleanText((row.title ?? ""), 80) || null });
    }
    for (let i = 0; i < batch.length; i += 200) {
      const { data: created, error } = await supabase.from(entity)
        .insert(batch.slice(i, i + 200)).select("*");
      if (error) throw new Error(error.message);
      // Count/emit only rows the DB actually returned — a zero-row
      // (RLS-blocked) insert is not an import success.
      inserted += created?.length ?? 0;
      createdRows.push(...((created ?? []) as Record<string, unknown>[]));
    }
  } else if (entity === "accounts") {
    const { data: existing } = await supabase
      .from("accounts").select("name").eq("org_id", org.orgId).limit(5000);
    const seen = new Set((existing ?? []).map((r) => r.name.trim().toLowerCase()));
    const batch: Record<string, unknown>[] = [];
    for (const [rowIndex, row] of dataRows.entries()) {
      const name = cleanText((row.name ?? ""), 120);
      if (!name) { skipped++; skip(rowIndex, "missing company name"); continue; }
      if (seen.has(name.toLowerCase())) { skipped++; skip(rowIndex, `duplicate company: ${name}`); continue; }
      seen.add(name.toLowerCase());
      batch.push({
        org_id: org.orgId, owner_id: org.userId, name,
        industry: cleanText((row.industry ?? ""), 80) || null,
        website: cleanText((row.website ?? ""), 200) || null,
        phone: cleanText((row.phone ?? ""), 30) || null,
        billing_city: cleanText((row.city ?? ""), 80) || null,
      });
    }
    for (let i = 0; i < batch.length; i += 200) {
      const { data: created, error } = await supabase.from("accounts")
        .insert(batch.slice(i, i + 200)).select("*");
      if (error) throw new Error(error.message);
      // Count/emit only rows the DB actually returned — a zero-row
      // (RLS-blocked) insert is not an import success.
      inserted += created?.length ?? 0;
      createdRows.push(...((created ?? []) as Record<string, unknown>[]));
    }
  } else {
    const batch: Record<string, unknown>[] = [];
    for (const [rowIndex, row] of dataRows.entries()) {
      const name = cleanText((row.name ?? ""), 120);
      if (!name) { skipped++; skip(rowIndex, "missing product name"); continue; }
      const price = Number((row.price ?? "").replace(/[^0-9.]/g, ""));
      const stock = Math.trunc(Number((row.stock ?? "").replace(/[^0-9-]/g, "")));
      batch.push({
        org_id: org.orgId, name,
        sku: cleanText((row.sku ?? ""), 60) || null,
        price_paise: Number.isFinite(price) ? Math.round(Math.min(price, 100_000_000) * 100) : 0,
        stock_quantity: Number.isFinite(stock) ? Math.max(0, Math.min(stock, 1_000_000)) : 0,
      });
    }
    for (let i = 0; i < batch.length; i += 200) {
      const { data: created, error } = await supabase.from("products")
        .insert(batch.slice(i, i + 200)).select("*");
      if (error) throw new Error(error.message);
      // Count/emit only rows the DB actually returned — a zero-row
      // (RLS-blocked) insert is not an import success.
      inserted += created?.length ?? 0;
      createdRows.push(...((created ?? []) as Record<string, unknown>[]));
    }
  }

  // Error file: every skipped row with its reason, downloadable
  // from the Import page (import_jobs; pre-migration it degrades to
  // the count in the banner, honestly labelled).
  let errorFileNote = "";
  if (rowErrors.length) {
    const { data: job } = await supabase.from("import_jobs").insert({
      org_id: org.orgId, entity, inserted_count: inserted,
      skipped_count: skipped,
      error_csv: importErrorCsv(headers, rowErrors).slice(0, 900000),
      created_by: org.userId,
    }).select("id").maybeSingle().then((r) => r, () => ({ data: null }));
    errorFileNote = job?.id
      ? ` Download the error file below to see why each skipped row failed.`
      : ` (Error file needs the latest migration — skipped rows are counted above.)`;
  }
  if (ignoredColumns.length)
    errorFileNote += ` Columns not mapped and ignored: ${ignoredColumns.join(", ")}.`;
  await auditSafe(org.orgId, org.userId, `${entity}.imported`, entity);
  const events = await emitImportEvents(supabase, org, entity, createdRows);
  const eventNote = events.capped
    ? ` Automation events fired for the first ${events.emitted} records only (cap ${IMPORT_EVENT_CAP} per import); ${events.capped} imported without events so workflows/webhooks were not spammed.`
    : events.failed
      ? ` Automation events could not be emitted for ${events.failed} record(s) — workflows/webhooks did not fire for them.`
      : events.emitted
        ? ` Automation events fired for ${events.emitted} record(s).`
        : "";
  revalidatePath(`/dashboard/${entity}`);
  redirect(`/dashboard/import?done=${encodeURIComponent(
    `Imported ${inserted} ${entity}${skipped ? ` · skipped ${skipped} duplicate/invalid rows` : ""}.${errorFileNote}${eventNote}`)}`);
}

/* ================= BATCH 1: SAMPLE DATA ================= */

export async function loadSampleData() {
  const org = await ctx();
  const supabase = await createClient();
  const { count } = await supabase
    .from("leads").select("id", { count: "exact", head: true }).eq("org_id", org.orgId);
  if ((count ?? 0) > 0) redirect("/dashboard");

  const { data: account } = await supabase.from("accounts").insert({
    org_id: org.orgId, owner_id: org.userId, name: "Sample: Sharma Traders",
    type: "prospect", industry: "Retail", billing_city: "Pune",
  }).select("id").single();
  const { data: contact } = await supabase.from("contacts").insert({
    org_id: org.orgId, owner_id: org.userId, account_id: account?.id ?? null,
    first_name: "Priya", last_name: "Sharma", email: "priya@sample.example",
    title: "Owner", lifecycle_stage: "sql",
  }).select("id").single();
  await supabase.from("leads").insert([
    { org_id: org.orgId, owner_id: org.userId, first_name: "Amit", last_name: "Verma", company: "Sample: Verma Logistics", email: "amit@sample.example", source: "website", status: "new", rating: "hot", score: 82 },
    { org_id: org.orgId, owner_id: org.userId, first_name: "Sneha", last_name: "Patil", company: "Sample: Patil Foods", email: "sneha@sample.example", source: "referral", status: "contacted", rating: "warm", score: 55 },
  ]);
  const { data: stages } = await supabase.from("deal_stages")
    .select("name").eq("org_id", org.orgId).order("position").limit(1);
  await supabase.from("deals").insert({
    org_id: org.orgId, owner_id: org.userId, account_id: account?.id ?? null,
    contact_id: contact?.id ?? null, title: "Sample: Annual supply contract",
    amount_paise: 45000000, stage: stages?.[0]?.name ?? "Qualification", probability: 30,
  });
  await supabase.from("tasks").insert({
    org_id: org.orgId, owner_id: org.userId, title: "Sample: Call Priya about the proposal",
    status: "open", priority: "high",
    due_at: new Date(Date.now() + 86400000).toISOString(),
  });
  await supabase.from("cases").insert({
    org_id: org.orgId, owner_id: org.userId, account_id: account?.id ?? null,
    subject: "Sample: Invoice copy request", status: "open", priority: "medium",
  });
  await auditSafe(org.orgId, org.userId, "workspace.sample_data", "organization", org.orgId);
  revalidatePath("/dashboard");
  redirect("/dashboard");
}

/* ================= BATCH 1: CUSTOM FIELDS ================= */

export async function createCustomField(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add custom fields.");
  const entity = cleanText(formData.get("entity"), 20);
  const label = cleanText(formData.get("label"), 60);
  const fieldType = cleanText(formData.get("field_type"), 20) || "text";
  if (!["lead", "contact", "account", "deal"].includes(entity)) throw new Error("Choose a record type.");
  if (!label) throw new Error("Field label is required.");
  if (!["text", "number", "select", "date", "checkbox"].includes(fieldType)) throw new Error("Invalid field type.");
  const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
  const options = cleanText(formData.get("options"), 500)
    .split(",").map((o) => o.trim()).filter(Boolean).slice(0, 30);
  const validation: Record<string, string | number> = {};
  const regex = cleanText(formData.get("validation_regex"), 200);
  if (regex) {
    try { new RegExp(regex); validation.regex = regex; }
    catch { redirect("/dashboard/settings?error=" + encodeURIComponent("Validation pattern is not a valid regex.")); }
  }
  const min = Number(formData.get("validation_min"));
  const max = Number(formData.get("validation_max"));
  if (formData.get("validation_min") && Number.isFinite(min)) validation.min = min;
  if (formData.get("validation_max") && Number.isFinite(max)) validation.max = max;
  const supabase = await createClient();
  const { error } = await supabase.from("custom_fields").insert({
    org_id: org.orgId, entity, key, label, field_type: fieldType, options,
    is_required: formData.get("is_required") === "on", validation,
  }).then((r) => r, () => ({ error: { message: "pre-migration" } }));
  if (error && error.message === "pre-migration") {
    const retry = await supabase.from("custom_fields").insert({
      org_id: org.orgId, entity, key, label, field_type: fieldType, options,
    });
    if (!retry.error) { revalidatePath("/dashboard/settings"); redirect("/dashboard/settings"); }
  }
  if (error) {
    redirect("/dashboard/settings?error=" + encodeURIComponent(
      /duplicate|unique/i.test(error.message)
        ? "A field with that label already exists for this record type."
        : error.message));
  }
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings");
}

export async function deleteCustomField(id: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can delete custom fields.");
  const supabase = await createClient();
  const result = await supabase.from("custom_fields").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, "Could not delete the custom field");
  if (failure) throw new Error(`${failure} The custom field was NOT deleted.`);
  revalidatePath("/dashboard/settings");
}

export async function saveCustomValues(entity: string, recordId: string, formData: FormData) {
  const org = await ctx();
  const table = { lead: "leads", contact: "contacts", account: "accounts", deal: "deals" }[entity];
  if (!table) throw new Error("Unknown record type.");
  const supabase = await createClient();
  const { data: fieldsRaw } = await supabase.from("custom_fields")
    .select("key, label, field_type, is_required, validation")
    .eq("org_id", org.orgId).eq("entity", entity)
    .then((r) => r, () => ({ data: null }));
  const fields = fieldsRaw ?? (await supabase.from("custom_fields")
    .select("key, field_type").eq("org_id", org.orgId).eq("entity", entity)).data;
  const values: Record<string, string | number | boolean> = {};
  for (const f of fields ?? []) {
    const raw = formData.get(`cf_${f.key}`);
    const rule = (f as { validation?: { regex?: string; min?: number; max?: number } }).validation ?? {};
    const label = (f as { label?: string }).label ?? f.key;
    if ((f as { is_required?: boolean }).is_required &&
        f.field_type !== "checkbox" && !cleanText(raw, 300)) {
      throw new Error(`“${label}” is required.`);
    }
    if (rule.regex && cleanText(raw, 300) &&
        !new RegExp(rule.regex).test(cleanText(raw, 300))) {
      throw new Error(`“${label}” does not match the required format.`);
    }
    if (f.field_type === "number" && raw !== "" && raw !== null) {
      const n = Number(raw);
      if (rule.min !== undefined && n < rule.min) throw new Error(`“${label}” must be at least ${rule.min}.`);
      if (rule.max !== undefined && n > rule.max) throw new Error(`“${label}” must be at most ${rule.max}.`);
    }
    if (f.field_type === "checkbox") values[f.key] = raw === "on";
    else if (f.field_type === "number") {
      const n = Number(raw);
      if (raw !== "" && Number.isFinite(n)) values[f.key] = n;
    } else {
      const v = cleanText(raw, 300);
      if (v) values[f.key] = v;
    }
  }
  const { error } = await supabase.from(table)
    .update({ custom_values: values }).eq("id", recordId).eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath(`/dashboard/${table}/${recordId}`);
}

/* ================= BATCH 1: SAVED VIEWS ================= */

export async function saveView(formData: FormData) {
  const org = await ctx();
  const entity = cleanText(formData.get("entity"), 20);
  const name = cleanText(formData.get("name"), 60);
  const query = cleanText(formData.get("query"), 300);
  const isShared = formData.get("is_shared") === "on";
  if (!["leads", "contacts", "accounts", "deals"].includes(entity) || !name) {
    throw new Error("View name is required.");
  }
  // Only plain filter params may persist — a saved view must never
  // smuggle done/error banners or foreign params into the list URL.
  const allowed = new Set(["q", "status", "stage", "type", "sort", "pipeline", "closing", "view"]);
  const safeQuery = [...new URLSearchParams(query).entries()]
    .filter(([k]) => allowed.has(k))
    .map(([k, v]) => `${k}=${encodeURIComponent(v.slice(0, 120))}`)
    .join("&");
  const supabase = await createClient();
  let { error } = await supabase.from("saved_views").insert({
    org_id: org.orgId, profile_id: org.userId, entity, name,
    query: safeQuery, is_shared: isShared,
  });
  if (error && isShared) {
    // is_shared arrives with 20261223230000; pre-migration save
    // privately and say so instead of failing the whole save.
    ({ error } = await supabase.from("saved_views").insert({
      org_id: org.orgId, profile_id: org.userId, entity, name, query: safeQuery,
    }));
    if (!error) {
      revalidatePath(`/dashboard/${entity}`);
      redirect(`/dashboard/${entity}?error=${encodeURIComponent(
        "View saved privately — sharing needs migration 20261223230000_crm_depth_phase2.sql."
      )}${safeQuery ? `&${safeQuery}` : ""}`);
    }
  }
  if (error) throw new Error(error.message);
  revalidatePath(`/dashboard/${entity}`);
  redirect(`/dashboard/${entity}${safeQuery ? `?${safeQuery}` : ""}`);
}

export async function deleteView(id: string, entity: string) {
  const org = await ctx();
  const supabase = await createClient();
  // Owners delete their own views; managers+ may also remove a
  // shared team view. Anyone else's private view is untouchable.
  let result = canManage(org.role)
    ? await supabase.from("saved_views").delete()
        .eq("id", id).eq("org_id", org.orgId)
        .or(`profile_id.eq.${org.userId},is_shared.eq.true`)
        .select("id")
    : await supabase.from("saved_views").delete()
        .eq("id", id).eq("org_id", org.orgId).eq("profile_id", org.userId)
        .select("id");
  if (result.error && canManage(org.role)) {
    // is_shared not migrated yet — fall back to own views only.
    result = await supabase.from("saved_views").delete()
      .eq("id", id).eq("org_id", org.orgId).eq("profile_id", org.userId)
      .select("id");
  }
  const failure = writeError(result, "Could not delete the saved view");
  if (failure) throw new Error(`${failure} The view was NOT deleted.`);
  // entity is caller-supplied; only plain dashboard segments may be
  // revalidated (no path traversal into arbitrary routes).
  if (/^[a-z][a-z0-9-]*$/.test(entity)) revalidatePath(`/dashboard/${entity}`);
}

/* ================= BATCH 2: INVOICE PAYMENT LINK / EMAIL ================= */

function razorpayAuth(): string | null {
  const id = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!id || !secret) return null;
  return "Basic " + Buffer.from(`${id}:${secret}`).toString("base64");
}

export async function createInvoicePaymentLink(invoiceId: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: invoice } = await supabase.from("invoices")
    .select("*").eq("id", invoiceId).eq("org_id", org.orgId).maybeSingle();
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.payment_link_url) redirect("/dashboard/books");
  const auth = razorpayAuth();
  if (!auth) {
    redirect("/dashboard/books?error=" + encodeURIComponent(
      "Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Vercel to create payment links."));
  }
  const due = invoice.total_paise - (invoice.amount_paid_paise ?? 0);
  if (due <= 0) redirect("/dashboard/books");
  const res = await fetch("https://api.razorpay.com/v1/payment_links", {
    method: "POST",
    headers: { Authorization: auth!, "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: due,
      currency: "INR",
      description: `Invoice ${invoice.number} from ${org.orgName}`,
      customer: {
        name: invoice.customer_name,
        ...(invoice.customer_email ? { email: invoice.customer_email } : {}),
      },
      notify: { sms: false, email: false },
      reminder_enable: true,
      notes: { org_id: org.orgId, invoice_id: invoice.id, invoice_number: invoice.number },
    }),
  });
  const json = (await res.json().catch(() => ({}))) as { id?: string; short_url?: string; error?: { description?: string } };
  if (!res.ok || !json.short_url) {
    redirect("/dashboard/books?error=" + encodeURIComponent(
      `Razorpay payment link failed: ${json.error?.description ?? `HTTP ${res.status}`}`));
  }
  const saved = await supabase.from("invoices").update({
    payment_link_id: json.id ?? null, payment_link_url: json.short_url,
  }).eq("id", invoice.id).eq("org_id", org.orgId).select("id");
  const saveFailure = writeError(saved, "Could not save the payment link");
  if (saveFailure)
    redirect("/dashboard/books?error=" + encodeURIComponent(
      `${saveFailure} A Razorpay link was created but NOT stored on the invoice — do not share it; retry to create a stored link.`));
  await auditSafe(org.orgId, org.userId, "invoice.payment_link", "invoice", invoice.id);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
}

export async function emailInvoice(invoiceId: string, kind: "invoice" | "reminder") {
  const org = await ctx();
  const supabase = await createClient();
  const { data: invoice } = await supabase.from("invoices")
    .select("*").eq("id", invoiceId).eq("org_id", org.orgId).maybeSingle();
  if (!invoice) throw new Error("Invoice not found.");
  if (!invoice.customer_email || !isValidEmail(invoice.customer_email)) {
    redirect("/dashboard/books?error=" + encodeURIComponent("This invoice has no valid customer email."));
  }
  if (!isEmailConfigured()) {
    redirect("/dashboard/books?error=" + encodeURIComponent(
      "Add RESEND_API_KEY and RESEND_FROM_EMAIL in Vercel to email invoices."));
  }
  const due = invoice.total_paise - (invoice.amount_paid_paise ?? 0);
  const sender = await loadSenderIdentity(supabase, org.orgId);
  const business = sender.businessName;
  const subject = kind === "reminder"
    ? `Reminder: invoice ${invoice.number} from ${business} — ${inr(due)} due`
    : `Invoice ${invoice.number} from ${business} — ${inr(invoice.total_paise)}`;
  const body = `
    <p>Hello ${escapeHtml(invoice.customer_name)},</p>
    <p>${kind === "reminder" ? "A friendly reminder that" : "Here is"} invoice
    <b>${escapeHtml(invoice.number)}</b> from <b>${escapeHtml(business)}</b>:
    total <b>${inr(invoice.total_paise)}</b> (incl. ${invoice.tax_percent}% GST)${invoice.due_date ? `, due by ${escapeHtml(invoice.due_date)}` : ""}.</p>
    ${invoice.payment_link_url ? `<p><a href="${escapeHtml(invoice.payment_link_url)}" style="display:inline-block;background:#176b3a;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Pay ${inr(due)} securely</a></p>` : ""}
    <p>Thank you for your business.</p>`;
  const res = await sendEmail({
    to: invoice.customer_email, subject, sender,
    html: emailShell(subject, body, sender),
  });
  await supabase.from("email_logs").insert({
    org_id: org.orgId, to_email: invoice.customer_email, subject,
    status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
    related_type: "invoice", related_id: invoice.id,
  });
  let reminderNote = "";
  if (res.ok && kind === "reminder") {
    const marked = await supabase.from("invoices")
      .update({ reminder_sent_at: new Date().toISOString() })
      .eq("id", invoice.id).eq("org_id", org.orgId).select("id");
    if (writeError(marked, "reminder"))
      reminderNote = " The reminder date could not be recorded on the invoice.";
  }
  revalidatePath("/dashboard/books");
  redirect(res.ok
    ? "/dashboard/books?done=" + encodeURIComponent(`Invoice ${invoice.number} emailed to ${invoice.customer_email}.${reminderNote}`)
    : "/dashboard/books?error=" + encodeURIComponent(`Email failed: ${res.error}`));
}

/* ================= BATCH 3: WHATSAPP TEMPLATES + BROADCAST ================= */

export async function createWhatsAppTemplate(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can manage templates.");
  const name = cleanText(formData.get("name"), 64).toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const body = cleanText(formData.get("body"), 1000);
  const category = cleanText(formData.get("category"), 20) || "utility";
  const status = cleanText(formData.get("status"), 20) || "draft";
  if (!name || !body) throw new Error("Template name and body are required.");
  if (!["utility", "marketing", "authentication"].includes(category)) throw new Error("Invalid category.");
  if (!["draft", "approved", "rejected"].includes(status)) throw new Error("Invalid status.");
  const supabase = await createClient();
  const { error } = await supabase.from("whatsapp_templates").insert({
    org_id: org.orgId, name, body, category, status,
    language: cleanText(formData.get("language"), 10) || "en_US",
  });
  if (error) {
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
      /duplicate|unique/i.test(error.message) ? "That template name already exists." : error.message));
  }
  revalidatePath("/dashboard/whatsapp");
  redirect("/dashboard/whatsapp");
}

export async function deleteWhatsAppTemplate(id: string) {
  const org = await ctx();
  if (!canDelete(org.role))
    back("/dashboard/whatsapp", "error", "You don't have permission to delete WhatsApp templates. Nothing was deleted.");
  const supabase = await createClient();
  const result = await supabase.from("whatsapp_templates").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id, name");
  const failure = writeError(result, "Could not delete WhatsApp template");
  if (failure) back("/dashboard/whatsapp", "error", `${failure} The template was NOT deleted.`);
  await auditSafe(org.orgId, org.userId, "whatsapp.template_deleted", "whatsapp_template", id);
  revalidatePath("/dashboard/whatsapp");
  back("/dashboard/whatsapp", "done", "WhatsApp template deleted. (Delete it in Meta Business Manager too if it was approved there.)");
}

export async function broadcastWhatsAppTemplate(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can broadcast.");
  const templateId = cleanText(formData.get("template_id"), 60);
  const audience = cleanText(formData.get("audience"), 20);
  const supabase = await createClient();
  const { data: template } = await supabase.from("whatsapp_templates")
    .select("*").eq("id", templateId).eq("org_id", org.orgId).maybeSingle();
  if (!template) throw new Error("Template not found.");
  if (template.status !== "approved") {
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
      "Only approved templates can be broadcast. Mark it approved once Meta approves it."));
  }
  const table = audience === "contacts" ? "contacts" : "leads";
  // WhatsApp opt-in respected — fail closed: if opt-in cannot be
  // read, broadcast to nobody rather than to everyone.
  const { data: people, error: peopleError } = await supabase.from(table)
    .select("id, first_name, phone").eq("org_id", org.orgId)
    .eq("whatsapp_opt_in", true)
    .not("phone", "is", null).limit(200);
  if (peopleError) {
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
      "Broadcast not sent: WhatsApp opt-in could not be verified, so nobody was messaged."));
  }
  const { data: dncRows } = await supabase.from(table)
    .select("id").eq("org_id", org.orgId).eq("do_not_contact", true).limit(2000)
    .then((r) => r, () => ({ data: null }));
  const dncIds = new Set((dncRows ?? []).map((r) => r.id));
  // Template {{n}} parameters: values separated by | from the form,
  // {{first_name}} merges per recipient; {{1}} defaults to first name.
  const paramValues = String(formData.get("template_params") ?? "")
    .split(/\r?\n|\|/).map((v) => v.trim()).slice(0, 10);
  if (templatePlaceholderCount(template.body) > paramValues.filter(Boolean).length + 1) {
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
      `Template "${template.name}" needs ${templatePlaceholderCount(template.body)} parameter(s) ({{1}}…); ` +
      `fill the parameter values (separated by |) before broadcasting — Meta rejects empty parameters.`));
  }
  let sent = 0;
  let queued = 0;
  for (const person of people ?? []) {
    if (dncIds.has(person.id)) continue;
    const to = normalizePhone(person.phone ?? "");
    if (to.length < 10) continue;
    const params = resolveTemplateParams({
      body: template.body, values: paramValues,
      record: { first_name: person.first_name, phone: to },
    });
    if (!params) continue;
    const res = await sendWhatsApp({
      to, body: template.body, templateName: template.name,
      templateParams: params,
      templateLanguage: template.language ?? undefined,
    });
    await supabase.from("whatsapp_messages").insert({
      org_id: org.orgId, direction: "outbound", to_phone: to,
      body: template.body, template_name: template.name,
      status: res.ok ? "sent" : "queued",
      provider_message_id: res.providerId ?? null,
      related_type: table === "leads" ? "lead" : "contact",
      related_id: person.id,
    });
    if (res.ok) sent++; else queued++;
  }
  await auditSafe(org.orgId, org.userId, "whatsapp.broadcast", "whatsapp_template", template.id);
  revalidatePath("/dashboard/whatsapp");
  if (sent === 0 && queued === 0) {
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
      `Broadcast "${template.name}" sent to nobody: no ${table} have WhatsApp opt-in with a phone number. ` +
      `Broadcasts only go to people who opted in — tick WhatsApp opt-in on the lead/contact first.`));
  }
  redirect("/dashboard/whatsapp?done=" + encodeURIComponent(
    `Broadcast "${template.name}": ${sent} sent${queued ? `, ${queued} queued (WhatsApp not connected)` : ""}.`));
}

/* ================= BATCH 3: EMAIL SEQUENCES ================= */

export async function createSequence(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can create sequences.");
  const name = cleanText(formData.get("name"), 120);
  if (!name) throw new Error("Sequence name is required.");
  const steps: { delay_days: number; subject: string; body: string; step_kind: string }[] = [];
  for (let i = 0; i < 5; i++) {
    const subject = cleanText(formData.get(`subject_${i}`), 200);
    const body = cleanText(formData.get(`body_${i}`), 5000);
    if (!subject && !body) continue;
    if (!subject || !body) {
      redirect("/dashboard/sequences?error=" + encodeURIComponent(
        `Step ${i + 1} is incomplete — add both a subject and a body, or clear the step. Nothing was saved.`));
    }
    const delay = Math.trunc(Number(formData.get(`delay_${i}`)));
    const kind = String(formData.get(`kind_${i}`) ?? "email");
    steps.push({
      delay_days: Number.isFinite(delay) ? Math.min(365, Math.max(0, delay)) : 0,
      subject, body,
      step_kind: ["email", "call", "whatsapp", "task"].includes(kind) ? kind : "email",
    });
  }
  if (steps.length === 0) throw new Error("Add at least one cadence step.");
  const supabase = await createClient();
  const { data: sequence, error } = await supabase.from("sequences")
    .insert({ org_id: org.orgId, name }).select("id").single();
  if (error) throw new Error(error.message);
  const { error: stepError } = await supabase.from("sequence_steps").insert(
    steps.map((s, i) => ({ sequence_id: sequence.id, position: i, ...s })))
    .then((r) => r, () => ({ error: { message: "pre-migration" } }));
  if (stepError) {
    // Pre-migration fallback: store as email steps without step_kind.
    const retry = await supabase.from("sequence_steps").insert(
      steps.map((s, i) => ({
        sequence_id: sequence.id, position: i,
        delay_days: s.delay_days, subject: s.subject, body: s.body,
      })));
    if (retry.error) throw new Error(retry.error.message);
  }
  revalidatePath("/dashboard/sequences");
  redirect("/dashboard/sequences");
}

export async function enrollInSequence(formData: FormData) {
  const org = await ctx();
  const sequenceId = cleanText(formData.get("sequence_id"), 60);
  const email = cleanText(formData.get("email"), 254).toLowerCase();
  const name = cleanText(formData.get("name"), 120) || null;
  // Enroll-from-record (lead/contact page) returns to that record;
  // only same-app dashboard paths are honoured.
  const returnToRaw = cleanText(formData.get("return_to"), 200);
  const returnTo = /^\/dashboard\/(leads|contacts)\/[0-9a-fA-F-]{36}$/.test(returnToRaw)
    ? returnToRaw : "/dashboard/sequences";
  if (!isValidEmail(email)) throw new Error("A valid email is required.");
  const supabase = await createClient();
  // The sequence must belong to this workspace — a foreign
  // sequence id must never enroll someone into another org's cadence.
  const { data: sequence } = await supabase.from("sequences")
    .select("id").eq("id", sequenceId).eq("org_id", org.orgId).maybeSingle();
  if (!sequence) {
    redirect(`${returnTo}?error=` + encodeURIComponent(
      "That sequence is not in this workspace. Nobody was enrolled."));
  }
  const { data: suppressed } = await supabase.from("email_suppressions")
    .select("id").eq("org_id", org.orgId).eq("email", email).maybeSingle();
  if (suppressed) {
    redirect(`${returnTo}?error=` + encodeURIComponent(
      `${email} has unsubscribed and cannot be enrolled.`));
  }
  if (await isDoNotContact(supabase, org.orgId, { email })) {
    redirect(`${returnTo}?error=` + encodeURIComponent(
      `${email} is marked Do not contact and cannot be enrolled in a sequence.`));
  }
  // Canonical enrollment FK (audit S3): explicit lead/contact from
  // the record page, else resolved by email in this org — so a
  // reply can stop the cadence and its mail hits the timeline.
  const link = await resolveCustomerLink(supabase, org.orgId, {
    email,
    leadId: cleanText(formData.get("lead_id"), 60) || null,
    contactId: cleanText(formData.get("contact_id"), 60) || null,
  });
  const { data: firstStep } = await supabase.from("sequence_steps")
    .select("delay_days").eq("sequence_id", sequenceId).eq("position", 0).maybeSingle();
  const enrollmentRow = {
    org_id: org.orgId, sequence_id: sequenceId, email, name,
    lead_id: link.leadId, contact_id: link.contactId,
    next_send_at: new Date(Date.now() + (firstStep?.delay_days ?? 0) * 86400000).toISOString(),
  };
  let { error } = await supabase.from("sequence_enrollments")
    .insert({ ...enrollmentRow, enrolled_by: org.userId });
  if (error && !/duplicate|unique/i.test(error.message)) {
    // Pre-migration fallback: enrolled_by arrives with Phase 2-A.
    ({ error } = await supabase.from("sequence_enrollments")
      .insert(enrollmentRow));
  }
  if (error) {
    redirect(`${returnTo}?error=` + encodeURIComponent(
      /duplicate|unique/i.test(error.message) ? "That email is already enrolled in this sequence." : error.message));
  }
  revalidatePath("/dashboard/sequences");
  revalidatePath(returnTo);
  redirect(`${returnTo}?done=` + encodeURIComponent(
    `${email} enrolled — a reply will stop the cadence automatically.`));
}

export async function toggleSequence(id: string, status: string) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/sequences", "error", "Only owners, admins and managers can manage sequences. Nothing was changed.");
  const next = status === "active" ? "paused" : "active";
  const supabase = await createClient();
  const result = await supabase.from("sequences")
    .update({ status: next })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeError(result, next === "paused" ? "Could not pause sequence" : "Could not resume sequence");
  if (failure) back("/dashboard/sequences", "error", `${failure} The sequence was NOT changed.`);
  revalidatePath("/dashboard/sequences");
  back("/dashboard/sequences", "done", next === "paused" ? "Sequence paused — enrolled people will not receive further steps until resumed." : "Sequence resumed.");
}

/** Edit name + existing steps (subject/body/delay/channel). Steps
 *  are matched by id AND sequence_id after the sequence itself is
 *  verified in this org, so a foreign step id can never be edited.
 *  Adding/removing steps stays create-a-new-sequence (enrollments
 *  point at step positions; silently renumbering would mis-send). */
export async function updateSequence(id: string, formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    back("/dashboard/sequences", "error", "Only owners, admins and managers can edit sequences. Nothing was changed.");
  const name = cleanText(formData.get("name"), 120);
  if (!name) back("/dashboard/sequences", "error", "Sequence name is required. Nothing was changed.");
  const supabase = await createClient();
  const { data: sequence } = await supabase.from("sequences")
    .select("id").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!sequence) back("/dashboard/sequences", "error", "Sequence not found. Nothing was changed.");
  const stepIds = formData.getAll("step_id")
    .filter((v): v is string => typeof v === "string" && !!v).slice(0, 20);
  const stepEdits: { id: string; patch: Record<string, unknown> }[] = [];
  for (const stepId of stepIds) {
    const subject = cleanText(formData.get(`subject_${stepId}`), 200);
    const body = cleanText(formData.get(`body_${stepId}`), 5000);
    if (!subject || !body)
      back("/dashboard/sequences", "error", "Every step needs both a subject and a body. Nothing was changed.");
    const delay = Math.trunc(Number(formData.get(`delay_${stepId}`)));
    const kind = String(formData.get(`kind_${stepId}`) ?? "email");
    stepEdits.push({
      id: stepId,
      patch: {
        subject, body,
        delay_days: Number.isFinite(delay) ? Math.min(365, Math.max(0, delay)) : 0,
        ...(["email", "call", "whatsapp", "task"].includes(kind) ? { step_kind: kind } : {}),
      },
    });
  }
  const renamed = await supabase.from("sequences").update({ name })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const renameFailure = writeError(renamed, "Could not update sequence");
  if (renameFailure) back("/dashboard/sequences", "error", `${renameFailure} The sequence was NOT changed.`);
  for (const edit of stepEdits) {
    let result = await supabase.from("sequence_steps").update(edit.patch)
      .eq("id", edit.id).eq("sequence_id", id).select("id");
    if (result.error && /step_kind|column|schema cache/i.test(result.error.message)) {
      const { step_kind: _dropped, ...withoutKind } = edit.patch;
      result = await supabase.from("sequence_steps").update(withoutKind)
        .eq("id", edit.id).eq("sequence_id", id).select("id");
    }
    const failure = writeError(result, "Could not update a sequence step");
    if (failure)
      back("/dashboard/sequences", "error",
        `${failure} The sequence name was saved, but that step was NOT changed — check the steps and save again.`);
  }
  await auditSafe(org.orgId, org.userId, "sequence.updated", "sequence", id);
  revalidatePath("/dashboard/sequences");
  back("/dashboard/sequences", "done", `Sequence “${name}” updated.`);
}

/* ================= BATCH 2: CANCEL SUBSCRIPTION ================= */

export async function cancelSubscription() {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) {
    back("/dashboard/billing", "error",
      "Only owners and admins can manage billing. Your subscription was NOT cancelled.");
  }
  const supabase = await createClient();
  const { data: sub, error: subError } = await supabase.from("subscriptions")
    .select("razorpay_subscription_id, status, cancel_at_period_end")
    .eq("org_id", org.orgId).maybeSingle();
  if (subError)
    back("/dashboard/billing", "error",
      `Could not load your subscription: ${subError.message} It was NOT cancelled.`);
  if (!sub?.razorpay_subscription_id)
    back("/dashboard/billing", "error",
      "No recurring Razorpay subscription was found for this workspace, so there was nothing to cancel.");
  if (sub.cancel_at_period_end || sub.status === "cancelled")
    back("/dashboard/billing", "done",
      "Your subscription is already set to cancel at the end of the current period. It will not renew.");
  const auth = razorpayAuth();
  if (!auth)
    back("/dashboard/billing", "error",
      "Razorpay is not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET), so the subscription could NOT be cancelled and would keep renewing. Add the keys in Vercel, then cancel again.");
  // Razorpay first: marking it cancelled locally while Razorpay still
  // charges would be a false success.
  let res: Response;
  try {
    res = await fetch(
      `https://api.razorpay.com/v1/subscriptions/${sub.razorpay_subscription_id}/cancel`,
      {
        method: "POST",
        headers: { Authorization: auth!, "Content-Type": "application/json" },
        body: JSON.stringify({ cancel_at_cycle_end: 1 }),
      }
    );
  } catch {
    back("/dashboard/billing", "error",
      "Could not reach Razorpay to cancel. Your subscription was NOT cancelled and will still renew — please try again.");
  }
  if (!res!.ok) {
    const json = (await res!.json().catch(() => ({}))) as
      { error?: { description?: string } };
    back("/dashboard/billing", "error",
      `Razorpay refused the cancellation (${json.error?.description ?? `HTTP ${res!.status}`}). Your subscription was NOT cancelled and will still renew.`);
  }
  // Razorpay accepted — now the local record must match, or say so.
  let localFailure: string | null = null;
  try {
    const svc = await createServiceClient();
    // Match the exact subscription Razorpay just cancelled: if a new
    // subscription replaced this row in the meantime, zero rows change
    // and we report it instead of cancelling the new one locally.
    const updated = await svc.from("subscriptions")
      .update({ status: "cancelled", cancel_at_period_end: true })
      .eq("org_id", org.orgId)
      .eq("razorpay_subscription_id", sub.razorpay_subscription_id)
      .select("org_id");
    if (updated.error) localFailure = updated.error.message;
    else if (!updated.data?.length) localFailure = "no local subscription row was updated";
  } catch (err) {
    localFailure = err instanceof Error ? err.message : "unknown error";
  }
  if (localFailure)
    back("/dashboard/billing", "error",
      `Razorpay accepted the cancellation, so it will not renew — but our local record could not be updated (${localFailure}). Billing may keep showing it as active until the Razorpay webhook syncs it.`);
  await auditSafe(org.orgId, org.userId, "billing.subscription_cancelled", "subscription");
  revalidatePath("/dashboard/billing");
  redirect("/dashboard/billing?done=" + encodeURIComponent(
    "Subscription cancelled. Your plan stays active until the current period ends."));
}
