"use server";

/**
 * Public web-to-lead form submission (Phase 3 hardened).
 * Unauthenticated endpoint, defended in depth: honeypot + minimum fill
 * time (bots), per-IP rate limiting, strict input validation/length
 * caps, published-only forms, submission limit + close date enforced,
 * and writes through the service client only after verification.
 * Bots get a fake success so they learn nothing.
 *
 * Logic/mapping core is pure (src/lib/forms/submission.ts): required
 * checks respect conditional visibility, calculations are recomputed
 * server-side, CRM mapping/dedupe (email or phone)/consent follow the
 * form's explicit published settings, and the submission records the
 * published form version it was answered against.
 */

import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import {
  HONEYPOT_FIELD,
  STARTED_AT_FIELD,
  cleanText,
  isValidEmail,
  looksLikeBot,
} from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";
import { scoreLead } from "@/lib/ai-engine";
import { fireOutboundWebhooks } from "@/lib/outbound-webhooks";
import { pickAssignee } from "@/lib/assignment";
import type { FormField } from "@/lib/form-fields";
import { normalizeSettings } from "@/lib/forms/schema";
import {
  bookingStartFromAnswers, findDuplicateLead, isStoreOnlyForm,
  leadDecision, mappingDecision,
  normalizePhone, processSubmission, type LeadAction,
} from "@/lib/forms/submission";
import { emitAndProcess } from "@/lib/integration/events";
import { formUploadDecision } from "@/lib/engagement";

interface FormRow {
  id: string;
  org_id: string;
  name?: string;
  is_active: boolean;
  status?: string;
  fields?: unknown;
  settings?: unknown;
  theme?: unknown;
  closes_at?: string | null;
  submission_limit?: number | null;
  published_version_id?: string | null;
  notify_email?: string | null;
  respondent_email?: boolean;
  lead_magnet_url?: string | null;
}

export async function submitWebForm(slug: string, formData: FormData) {
  const safeSlug = cleanText(slug, 120);
  const returnTo = cleanText(formData.get("return_to"), 200);
  // Connected form on a public page: return the visitor to that page
  // instead of throwing them to /f. Only a strict /p/<org>/<page>
  // path is honoured — never an arbitrary/open redirect.
  const pageReturn = /^\/p\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(returnTo)
    ? returnTo : null;
  const base = returnTo === "widget" ? `/widget/${safeSlug}`
    : pageReturn ?? `/f/${safeSlug}`;
  const anchor = pageReturn ? "#enquire" : "";
  const done = (endingId?: string | null) =>
    redirect(`${base}?sent=1${endingId ? `&ending=${encodeURIComponent(endingId)}` : ""}${anchor}`);

  let svc;
  try {
    svc = await createServiceClient();
  } catch {
    redirect(`${base}?error=unavailable${anchor}`);
  }

  const full = await svc.from("web_forms")
    .select("id, org_id, name, is_active, status, fields, settings, theme, closes_at, submission_limit, published_version_id, notify_email, respondent_email, lead_magnet_url")
    .eq("slug", safeSlug).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const form = (full.data ?? (await svc.from("web_forms")
    .select("id, org_id, name, is_active, fields, closes_at, submission_limit")
    .eq("slug", safeSlug).maybeSingle()
    .then((r) => r, () => ({ data: null }))).data ??
    (await svc.from("web_forms")
      .select("id, org_id, is_active").eq("slug", safeSlug).maybeSingle()).data) as FormRow | null;
  // Draft/archived forms are never publicly submittable, even if a
  // stale link or embed points at them.
  if (!form || !form.is_active || (form.status && form.status !== "published")) {
    redirect(`${base}?error=closed${anchor}`);
  }
  if (form.closes_at && new Date(form.closes_at).getTime() < Date.now()) {
    redirect(`${base}?error=closed${anchor}`);
  }

  const bot = looksLikeBot({
    honeypot: formData.get(HONEYPOT_FIELD),
    startedAt: formData.get(STARTED_AT_FIELD),
  });
  const withinLimit = await rateLimitRequest(`web-form:${safeSlug}`, 5, 10 * 60 * 1000);
  if (bot || !withinLimit) {
    await svc.from("security_events").insert({
      org_id: form.org_id,
      kind: bot ? "honeypot_tripped" : "rate_limited",
      detail: { surface: "web_form", slug: safeSlug },
    }).then(() => undefined, () => undefined);
    done();
  }

  if (form.submission_limit) {
    const { count } = await svc.from("form_submissions")
      .select("id", { count: "exact", head: true })
      .eq("form_id", form.id)
      .then((r) => r, () => ({ count: null }));
    if (count != null && count >= form.submission_limit) {
      redirect(`${base}?error=closed${anchor}`);
    }
  }

  const builderFields = (Array.isArray(form.fields) ? form.fields : []) as FormField[];
  const settings = normalizeSettings(form.settings, builderFields);
  // Store-only ("just store responses in Forms"): normalizeSettings
  // coerces the unknown store_only target to "lead", so restore it
  // from the raw settings/theme marker. With target store_only the
  // mapping/lead decisions below return "none" and neither the
  // lead branch nor the ticket branch runs — truly no CRM record.
  if (isStoreOnlyForm(form.settings, form.theme))
    settings.crmMapping.target = "store_only" as typeof settings.crmMapping.target;
  const raw: Record<string, string> = {};
  for (const field of builderFields) {
    const value = formData.get(`ans_${field.id}`);
    if (typeof value === "string" && value)
      raw[field.id] = value.startsWith("data:image")
        ? value.slice(0, 200000)
        : cleanText(value, 2000);
  }
  // Real file uploads: the file posts as file_<fieldId>. A filename
  // alone is never stored as if a file arrived — ans_ for a file
  // field is discarded, and only a validated file (shared type
  // allowlist, 4 MB cap) counts toward required/answers. Bytes are
  // stored after the other validations pass, below.
  interface PendingFile {
    fieldId: string; file: File; contentType: string; safeName: string;
  }
  const pendingFiles: PendingFile[] = [];
  for (const field of builderFields) {
    if (field.type !== "file") continue;
    delete raw[field.id];
    const entry = formData.get(`file_${field.id}`);
    if (entry instanceof File && entry.size > 0) {
      const decision = formUploadDecision({ name: entry.name, size: entry.size });
      if (!decision.ok) redirect(`${base}?error=file${anchor}`);
      const safeName = entry.name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "upload";
      pendingFiles.push({
        fieldId: field.id, file: entry,
        contentType: decision.contentType, safeName,
      });
      raw[field.id] = safeName;
    }
  }
  if (pendingFiles.length > 5) redirect(`${base}?error=file${anchor}`);

  const processed = processSubmission({ fields: builderFields, raw, settings });
  if (builderFields.length > 0 && processed.missingRequired.length > 0) {
    redirect(`${base}?error=invalid${anchor}`);
  }
  if (settings.crmMapping.requireConsent && processed.consent !== true) {
    redirect(`${base}?error=consent${anchor}`);
  }

  const mapped = processed.mapped;
  const name = cleanText(formData.get("name"), 120) || cleanText(mapped.name, 120);
  const email = (cleanText(formData.get("email"), 254) ||
    cleanText(mapped.email, 254)).toLowerCase() || null;
  const phone = cleanText(formData.get("phone"), 20) ||
    cleanText(mapped.phone, 20) || null;
  const company = cleanText(formData.get("company"), 120) ||
    cleanText(mapped.company, 120) || null;
  const message = cleanText(formData.get("message"), 1000) ||
    cleanText(mapped.message, 1000) ||
    (builderFields.length > 0
      ? builderFields
          .filter((f) => processed.answers[f.id] && !processed.answers[f.id].startsWith("data:image"))
          .map((f) => `${f.label}: ${processed.answers[f.id]}`)
          .join("\n").slice(0, 1000) || null
      : null);
  const utmSource = cleanText(formData.get("utm_source"), 80) || null;
  const utmCampaign = cleanText(formData.get("utm_campaign"), 80) || null;
  if (builderFields.length === 0 &&
      (!name || (email && !isValidEmail(email)) || (!email && !phone))) {
    redirect(`${base}?error=invalid${anchor}`);
  }
  if (email && !isValidEmail(email)) redirect(`${base}?error=invalid${anchor}`);
  const safeName = name || "Form respondent";

  // Store validated files in the private org-files bucket. If
  // storage refuses, the whole submission fails honestly with a
  // retry message — never a fake success with the file dropped.
  const uploadedFiles: { safeName: string; path: string; size: number }[] = [];
  for (const pending of pendingFiles) {
    if (!processed.visibleFieldIds.includes(pending.fieldId)) continue;
    const path = `${form.org_id}/form/${form.id}/` +
      `${Date.now()}-${globalThis.crypto.randomUUID().slice(0, 8)}-${pending.safeName}`;
    const { error: uploadError } = await svc.storage.from("org-files")
      .upload(path, pending.file, { contentType: pending.contentType })
      .then((r) => r, () => ({ error: { message: "upload failed" } }));
    if (uploadError) {
      console.error(`Form upload failed for ${safeSlug}: ${uploadError.message}`);
      redirect(`${base}?error=file${anchor}`);
    }
    uploadedFiles.push({ safeName: pending.safeName, path, size: pending.file.size });
    processed.answers[pending.fieldId] =
      `${pending.safeName} (stored in org-files: ${path})`;
  }

  const [firstName, ...rest] = safeName.split(/\s+/);
  const { score, band } = scoreLead({
    source: "website",
    status: "new",
    hasEmail: !!email,
    hasPhone: !!phone,
    hasCompany: !!company,
    daysSinceCreated: 0,
    activityCount: 0,
    lastActivityDaysAgo: null,
  });

  const target = settings.crmMapping.target;
  let mappedRecordId: string | null = null;
  let mappedAction: LeadAction = "none";

  if (target !== "lead") {
    const bookingStartsAt =
      target === "booking"
        ? bookingStartFromAnswers(builderFields, processed.answers)
        : null;
    // Dedupe candidates for contact/subscriber; ticket/booking always create.
    const contactCandidates: Record<string, unknown>[] = [];
    if (target === "contact" || target === "subscriber") {
      if (settings.crmMapping.dedupeBy.includes("email") && email) {
        const { data } = await svc.from("contacts")
          .select("id, email, phone").eq("org_id", form.org_id)
          .ilike("email", email).limit(5).then((r) => r, () => ({ data: null }));
        contactCandidates.push(...((data ?? []) as Record<string, unknown>[]));
      }
      const pk = normalizePhone(phone);
      if (settings.crmMapping.dedupeBy.includes("phone") && pk.length >= 7) {
        const { data } = await svc.from("contacts")
          .select("id, email, phone").eq("org_id", form.org_id)
          .ilike("phone", `%${pk}`).limit(20).then((r) => r, () => ({ data: null }));
        for (const row of (data ?? []) as Record<string, unknown>[])
          if (!contactCandidates.some((c) => c.id === row.id)) contactCandidates.push(row);
      }
    }
    const dup = findDuplicateLead(
      contactCandidates as { id: string; email?: string | null; phone?: string | null }[],
      { email, phone }, settings.crmMapping.dedupeBy
    );
    const decision = mappingDecision({
      mapping: settings.crmMapping, consent: processed.consent,
      duplicate: dup, email, bookingStartsAt,
    });
    mappedAction = decision.action;

    if (decision.action === "review" && dup) {
      mappedRecordId = dup.lead.id;
    } else if (decision.action === "updated" && dup) {
      mappedRecordId = dup.lead.id;
      const existing = dup.lead as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (!existing.email && email) patch.email = email;
      if (!existing.phone && phone) patch.phone = phone;
      if (Object.keys(patch).length)
        await svc.from("contacts").update(patch)
          .eq("org_id", form.org_id).eq("id", mappedRecordId)
          .then(() => undefined, () => undefined);
    } else if (decision.action === "created" &&
               (target === "contact" || target === "subscriber")) {
      const { data: contact } = await svc.from("contacts").insert({
        org_id: form.org_id, first_name: firstName,
        last_name: rest.join(" ") || "-", email, phone,
        lifecycle_stage: "lead",
        // Consent recorded from the form, never presumed.
        whatsapp_opt_in: processed.consent ?? false,
      }).select("id").single().then((r) => r, () => ({ data: null }));
      mappedRecordId = (contact as { id: string } | null)?.id ?? null;
      if (!mappedRecordId && email) {
        // Unique-email race: reuse the contact created first.
        const { data: existing } = await svc.from("contacts").select("id")
          .eq("org_id", form.org_id).ilike("email", email).maybeSingle()
          .then((r) => r, () => ({ data: null }));
        mappedRecordId = (existing as { id: string } | null)?.id ?? null;
        if (mappedRecordId) mappedAction = "updated";
      }
      if (!mappedRecordId) mappedAction = "none";
    }
    if (target === "subscriber" && mappedRecordId && email) {
      // Consent recorded above: re-subscribing clears a prior opt-out
      // and stamps the recorded email opt-in Campaigns sends to.
      await svc.from("email_suppressions").delete()
        .eq("org_id", form.org_id).ilike("email", email)
        .then(() => undefined, () => undefined);
      await svc.from("contacts").update({
        email_opt_in: true,
        email_opt_in_at: new Date().toISOString(),
        email_opt_in_source: "form_subscriber",
      }).eq("org_id", form.org_id).eq("id", mappedRecordId)
        .then(() => undefined, () => undefined);
    }
    if (decision.action === "created" && target === "ticket") {
      let contactId: string | null = null;
      if (email) {
        const { data } = await svc.from("contacts").select("id")
          .eq("org_id", form.org_id).ilike("email", email).maybeSingle()
          .then((r) => r, () => ({ data: null }));
        contactId = (data as { id: string } | null)?.id ?? null;
      }
      const subject = (message?.split("\n")[0] || `Support request from ${safeName}`)
        .slice(0, 160);
      const full = await svc.from("cases").insert({
        org_id: form.org_id, subject, description: message,
        priority: "medium", customer_email: email, contact_id: contactId,
      }).select("id").single().then((r) => r, () => ({ data: null }));
      let ticketId = (full.data as { id: string } | null)?.id ?? null;
      if (!ticketId) {
        const retry = await svc.from("cases").insert({
          org_id: form.org_id, subject, description: message,
          priority: "medium", contact_id: contactId,
        }).select("id").single().then((r) => r, () => ({ data: null }));
        ticketId = (retry.data as { id: string } | null)?.id ?? null;
      }
      mappedRecordId = ticketId;
      if (!ticketId) mappedAction = "none";
    }
    if (decision.action === "created" && target === "booking" && bookingStartsAt) {
      const { data: booking } = await svc.from("appointments").insert({
        org_id: form.org_id, customer_name: safeName, phone, email,
        service: form.name ?? safeSlug, starts_at: bookingStartsAt,
        status: "booked",
      }).select("id").single().then((r) => r, () => ({ data: null }));
      mappedRecordId = (booking as { id: string } | null)?.id ?? null;
      if (!mappedRecordId) mappedAction = "none";
    }
  }

  // Explicit dedupe: candidates by email and/or phone per the mapping.
  const candidates: Record<string, unknown>[] = [];
  if (target === "lead" && settings.crmMapping.dedupeBy.includes("email") && email) {
    const { data } = await svc.from("leads")
      .select("id, email, phone, company, score")
      .eq("org_id", form.org_id).ilike("email", email).limit(5)
      .then((r) => r, () => ({ data: null }));
    candidates.push(...((data ?? []) as Record<string, unknown>[]));
  }
  const phoneKey = normalizePhone(phone);
  if (target === "lead" && settings.crmMapping.dedupeBy.includes("phone") && phoneKey.length >= 7) {
    const { data } = await svc.from("leads")
      .select("id, email, phone, company, score")
      .eq("org_id", form.org_id).ilike("phone", `%${phoneKey}`).limit(20)
      .then((r) => r, () => ({ data: null }));
    for (const row of (data ?? []) as Record<string, unknown>[])
      if (!candidates.some((c) => c.id === row.id)) candidates.push(row);
  }
  const duplicate = findDuplicateLead(
    candidates as { id: string; email?: string | null; phone?: string | null }[],
    { email, phone },
    settings.crmMapping.dedupeBy
  );
  const decision = target === "lead"
    ? leadDecision({
        mapping: settings.crmMapping,
        consent: processed.consent,
        duplicate,
      })
    : { action: "none" as LeadAction, reason: `mapped to ${target}` };

  let leadId: string | null = null;
  let leadAction: LeadAction = decision.action;
  const consentPatch =
    processed.consent != null ? { whatsapp_opt_in: processed.consent } : {};
  // New leads: no consent field on the form means NOT opted in
  // (explicit false, so this holds even before the default-false
  // migration). Updates above only touch opt-in when the form
  // actually asked, so a resubmit cannot wipe recorded consent.
  const createConsentPatch = { whatsapp_opt_in: processed.consent ?? false };

  if (decision.action === "updated" && duplicate) {
    leadId = duplicate.lead.id;
    const existing = duplicate.lead as Record<string, unknown>;
    const patch: Record<string, unknown> = { ...consentPatch };
    if (!existing.company && company) patch.company = company;
    if (!existing.email && email) patch.email = email;
    if (!existing.phone && phone) patch.phone = phone;
    if (typeof existing.score === "number" && score > existing.score) {
      patch.score = score;
      patch.rating = band;
    }
    if (Object.keys(patch).length) {
      const { error } = await svc.from("leads").update(patch)
        .eq("org_id", form.org_id).eq("id", leadId);
      if (error && "whatsapp_opt_in" in patch) {
        const { whatsapp_opt_in: _w, ...restPatch } = patch;
        void _w;
        if (Object.keys(restPatch).length)
          await svc.from("leads").update(restPatch)
            .eq("org_id", form.org_id).eq("id", leadId)
            .then(() => undefined, () => undefined);
      }
    }
  } else if (decision.action === "review" && duplicate) {
    leadId = duplicate.lead.id; // linked for context; no lead created/changed
  } else if (decision.action === "created") {
    const ownerId = await pickAssignee(form.org_id, "website");
    const attempts: Record<string, unknown>[] = [
      { org_id: form.org_id, first_name: firstName, last_name: rest.join(" ") || "-",
        company, email, phone,
        source: utmSource ? `website:${utmSource}`.slice(0, 40) : "website",
        owner_id: ownerId, rating: band, score,
        utm_source: utmSource, utm_campaign: utmCampaign, ...createConsentPatch },
      { org_id: form.org_id, first_name: firstName, last_name: rest.join(" ") || "-",
        company, email, phone, source: "website",
        owner_id: ownerId, rating: band, score, ...createConsentPatch },
      { org_id: form.org_id, first_name: firstName, last_name: rest.join(" ") || "-",
        company, email, phone, source: "website",
        owner_id: ownerId, rating: band, score },
    ];
    for (const row of attempts) {
      const { data: lead, error } = await svc.from("leads").insert(row)
        .select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
      if (lead) { leadId = (lead as { id: string }).id; break; }
      // Unique-email race: another submission created it first.
      if (error && /duplicate|unique/i.test(error.message) && email) {
        const { data: existing } = await svc.from("leads").select("id")
          .eq("org_id", form.org_id).ilike("email", email).maybeSingle();
        if (existing) {
          leadId = (existing as { id: string }).id;
          leadAction = "updated";
          break;
        }
      }
    }
    if (!leadId) leadAction = "none";
  }

  if (target === "lead") {
    mappedRecordId = leadId;
    mappedAction = leadAction;
  }

  // Lead magnet + respondent confirmation + owner notify email.
  try {
    const needsMail = email && (form.lead_magnet_url || form.respondent_email);
    if (needsMail || form.notify_email) {
      const { sendEmail, emailShell, isEmailConfigured } = await import("@/lib/email");
      if (isEmailConfigured()) {
        // Sender identity: website/business name (connected page
        // title first, then brand/org business name — never the raw
        // workspace slug/test name), reply-to the owner/business
        // inbox. The owner notification replies to the submitter.
        const { loadSenderIdentity } = await import("@/lib/email-identity");
        const sender = await loadSenderIdentity(svc, form.org_id, {
          formName: form.name ?? null,
          formSlug: safeSlug,
          notifyEmail: form.notify_email ?? null,
        });
        const business = sender.businessName;
        if (email && form.lead_magnet_url) {
          await sendEmail({
            to: email,
            subject: `Your download from ${business}`,
            html: emailShell("Your download",
              `<p>Thanks for your enquiry. Here is your download:</p>
               <p><a href="${form.lead_magnet_url}">Download now</a></p>`,
              sender),
            sender,
          });
        } else if (email && form.respondent_email) {
          await sendEmail({
            to: email,
            subject: `We received your enquiry — ${business}`,
            html: emailShell("Thank you",
              `<p>${processed.ending?.message || "Your enquiry has been received. The team will get back to you shortly."}</p>`,
              sender),
            sender,
          });
        }
        if (form.notify_email && isValidEmail(form.notify_email)) {
          const notifySender = { ...sender, replyTo: email || null };
          await sendEmail({
            to: form.notify_email,
            subject: `New form submission: ${form.name ?? business}`,
            html: emailShell("New submission",
              `<p>${safeName}${company ? ` from ${company}` : ""} submitted your form.</p>
               <p>${[email, phone].filter(Boolean).join(" · ")}</p>`,
              notifySender),
            sender: notifySender,
          });
        }
      }
    }
  } catch { /* email is best-effort */ }

  let versionNumber: number | null = null;
  if (form.published_version_id) {
    const { data } = await svc.from("form_versions")
      .select("version_number").eq("id", form.published_version_id)
      .eq("org_id", form.org_id).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    versionNumber = (data as { version_number: number } | null)?.version_number ?? null;
  }
  const startedAt = Number(formData.get(STARTED_AT_FIELD));
  const durationSeconds =
    Number.isFinite(startedAt) && startedAt > 0
      ? Math.min(86400, Math.max(0, Math.round((Date.now() - startedAt) / 1000)))
      : null;

  const submission: Record<string, unknown> = {
    org_id: form.org_id,
    form_id: form.id,
    lead_id: leadId,
    name: safeName,
    email,
    phone,
    company,
    message,
    answers: processed.answers,
    score: processed.score,
    form_version_id: form.published_version_id ?? null,
    form_version_number: versionNumber,
    consent: processed.consent,
    lead_action: leadAction,
    ending_id: processed.ending?.id ?? null,
    duration_seconds: durationSeconds,
    mapped_target: target,
    mapped_record_id: mappedRecordId,
    mapped_action: mappedAction,
  };
  let submissionId: string | null = null;
  const insertSubmission = async (row: Record<string, unknown>) => {
    const { data, error } = await svc.from("form_submissions").insert(row)
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (data) submissionId = (data as { id: string }).id;
    return error;
  };
  const subError = await insertSubmission(submission);
  if (subError) {
    const {
      form_version_id: _v, form_version_number: _vn, consent: _c,
      lead_action: _la, ending_id: _e, duration_seconds: _d,
      mapped_target: _mt, mapped_record_id: _mr, mapped_action: _ma, ...mid
    } = submission;
    void _v; void _vn; void _c; void _la; void _e; void _d;
    void _mt; void _mr; void _ma;
    const midError = await insertSubmission(mid);
    if (midError) {
      const { answers: _a, score: _s, ...legacy } = mid;
      void _a; void _s;
      await insertSubmission(legacy);
    }
  }

  // Attachment rows for uploaded files, on the mapped record when
  // there is one (lead/contact/case), else on the submission itself
  // ('form_submission' needs migration 20261223220000; before it the
  // answer text above still carries the exact storage path).
  if (uploadedFiles.length > 0) {
    const relatedType = target === "lead" && mappedRecordId ? "lead"
      : (target === "contact" || target === "subscriber") && mappedRecordId ? "contact"
      : target === "ticket" && mappedRecordId ? "case"
      : submissionId ? "form_submission" : null;
    const relatedId = relatedType === "form_submission"
      ? submissionId : mappedRecordId;
    if (relatedType && relatedId) {
      for (const uploaded of uploadedFiles) {
        const { error: fileRowError } = await svc.from("record_files").insert({
          org_id: form.org_id, related_type: relatedType,
          related_id: relatedId, file_name: uploaded.safeName,
          storage_path: uploaded.path, size_bytes: uploaded.size,
        }).then((r) => r, () => ({ error: { message: "insert failed" } }));
        if (fileRowError)
          console.error(
            `Form upload stored at ${uploaded.path} but record_files row failed: ${fileRowError.message}`);
      }
    }
  }

  // Cross-app events (Phase 4): form.submitted + the mapped record's
  // created event, delivered via outbox (webhooks/timeline/workflows).
  // Pre-migration emit returns null → previous inline webhook fires,
  // exactly once either way.
  const idem = submissionId ? `form-submission:${submissionId}` : null;
  const emitted = await emitAndProcess(svc, {
    orgId: form.org_id,
    eventType: "form.submitted",
    aggregateType: "form",
    aggregateId: form.id,
    idempotencyKey: idem,
    payload: {
      form_name: form.name ?? safeSlug, form_slug: safeSlug,
      form_version_id: form.published_version_id ?? null,
      lead_id: leadId, lead_action: leadAction,
      mapped_target: target, mapped_record_id: mappedRecordId,
      mapped_action: mappedAction, consent: processed.consent,
      ...(target === "ticket" && mappedRecordId ? { case_id: mappedRecordId } : {}),
      ...(target === "contact" || target === "subscriber"
        ? { contact_id: mappedRecordId } : {}),
    },
  }).catch(() => null);
  if (!emitted) {
    await fireOutboundWebhooks(form.org_id, "form.submitted", {
      name, email, phone, company, message,
      form_slug: safeSlug,
      form_version_id: form.published_version_id ?? null,
      lead_id: leadId, lead_action: leadAction,
      mapped_target: target, mapped_record_id: mappedRecordId,
      mapped_action: mappedAction, consent: processed.consent,
    });
  } else if (mappedRecordId && mappedAction === "created") {
    const createdEvent = {
      lead: ["lead.created", "lead"],
      contact: ["contact.created", "contact"],
      ticket: ["case.created", "case"],
      subscriber: ["subscriber.subscribed", "contact"],
      booking: ["booking.created", "appointment"],
    }[target] as [string, string];
    await emitAndProcess(svc, {
      orgId: form.org_id,
      eventType: createdEvent[0],
      aggregateType: createdEvent[1],
      aggregateId: mappedRecordId,
      correlationId: emitted.correlationId,
      causationId: emitted.eventId,
      idempotencyKey: idem ? `${idem}:${createdEvent[0]}` : null,
      payload: {
        form_slug: safeSlug,
        lead_id: target === "lead" ? mappedRecordId : null,
        contact_id: target === "contact" || target === "subscriber"
          ? mappedRecordId : null,
        case_id: target === "ticket" ? mappedRecordId : null,
      },
    }).catch(() => null);
  }

  if (leadId && message && leadAction !== "review") {
    await svc.from("notes").insert({
      org_id: form.org_id,
      related_type: "lead",
      related_id: leadId,
      body: `Web form message: ${message}`,
    }).then(() => undefined, () => undefined);
  }

  try {
    const { data: admins } = await svc
      .from("organization_members")
      .select("profile_id")
      .eq("org_id", form.org_id)
      .in("role", ["owner", "admin"]);
    if (admins && admins.length > 0) {
      await svc.from("notifications").insert(
        admins.map((a) => ({
          org_id: form.org_id,
          profile_id: a.profile_id,
          title: mappedAction === "review"
            ? "Form submission held for review (possible duplicate)"
            : target === "ticket" ? "New Desk ticket from your form"
            : target === "booking" ? "New booking from your form"
            : target === "subscriber" ? "New campaign subscriber"
            : target === "contact" ? "New contact from your form"
            : mappedAction === "updated"
              ? "Returning lead submitted your form"
              : "New web form lead",
          body: `${safeName}${company ? ` from ${company}` : ""} just submitted your form.`,
          link: target === "ticket" && mappedRecordId
            ? `/dashboard/cases/${mappedRecordId}`
            : target === "contact" || target === "subscriber"
              ? mappedRecordId ? `/dashboard/contacts/${mappedRecordId}` : "/dashboard/contacts"
              : target === "booking" ? "/dashboard/calendar"
              : leadId ? `/dashboard/leads/${leadId}` : "/dashboard/leads",
        }))
      );
    }
  } catch {
    /* notification is best-effort */
  }

  if (processed.ending?.redirectUrl?.startsWith("https://")) {
    redirect(processed.ending.redirectUrl);
  }
  done(processed.ending?.id ?? null);
}
