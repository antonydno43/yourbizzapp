/**
 * Flow 4 — Website enquiry -> CRM Lead.
 *
 * Superset of the existing built-in page enquiry (which only inserts
 * a lead and stuffs the message into `company`): guard -> validate ->
 * idempotency claim -> Lead with source 'website' + full UTM +
 * page attribution (dedupe by email, then phone — a returning
 * enquirer updates the existing lead instead of duplicating) ->
 * assignment rules (lib/assignment pickAssignee) -> message as a
 * CRM note -> follow-up Task at +24h -> cadence enrolment when a
 * sequence is configured AND consent was given -> auto-reply +
 * owner alert emails, audited in email_logs.
 *
 * Cadence configuration: payload.sequenceId, else
 * organizations.settings.enquiry_sequence_id (or
 * cadence_sequence_id). With neither, enrolment is reported skipped
 * — enquirers are never guessed into an arbitrary sequence.
 * Suppressed / do-not-contact addresses are never enrolled (same
 * rule as the Sequences UI).
 */

import {
  StepLog, alertOwners, claimSubmission, cleanEmail, cleanText,
  consentError, dashboardLinks, duplicateResult, escapeHtml, escapeLike,
  finishSubmission, guardPublicSubmission, insertWithFallback,
  isMissingColumnError, isUniqueViolation, isValidEmail,
  loadOrgContext, normalizeIndianPhone, ownerRecipients,
  sendFlowEmail, splitName,
  type FlowEmail, type FlowOptions, type FlowResult,
  type PublicPayloadBase, type Svc,
} from "./common.ts";
import { loadSenderIdentity } from "../email-identity.ts";
import { validateEnquiry } from "../page-enquiry.ts";
import { scoreLead } from "../ai-engine.ts";
import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

export interface EnquiryPayload extends PublicPayloadBase {
  name: string;
  phone?: string | null;
  email?: string | null;
  message?: string | null;
  company?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmTerm?: string | null;
  utmContent?: string | null;
  /** Cadence to enrol into (else org settings, else skipped). */
  sequenceId?: string | null;
}

export interface EnquiryData {
  leadId: string;
  leadAction: "created" | "updated";
  assignedTo: string | null;
  followUpTaskId: string | null;
  sequenceEnrollmentId: string | null;
  idempotencyKey: string;
}

export function validateEnquiryPayload(
  payload: EnquiryPayload
): Record<string, string> {
  const fields: Record<string, string> = {};
  const base = validateEnquiry({
    name: cleanText(payload.name, 120),
    phone: cleanText(payload.phone, 20),
    email: cleanText(payload.email, 254),
  });
  if (base) {
    if (!cleanText(payload.name, 120)) fields.name = "Please add your name.";
    else fields.contact = "Please add a phone number or a valid email.";
  }
  if (cleanText(payload.phone, 20) &&
      !normalizeIndianPhone(payload.phone)) {
    fields.phone = "Please add a valid 10-digit mobile number.";
  }
  if (cleanText(payload.email, 254) &&
      !isValidEmail(cleanEmail(payload.email))) {
    fields.email = "That email does not look valid.";
  }
  return fields;
}

interface LeadRow {
  id: string; email: string | null; phone: string | null;
  company: string | null; owner_id: string | null; score: number | null;
}

export async function submitEnquiry(
  svc: Svc,
  orgId: string,
  payload: EnquiryPayload,
  options?: FlowOptions
): Promise<FlowResult<EnquiryData>> {
  const log = new StepLog();
  const emails: FlowEmail[] = [];
  const ids: Record<string, string | null> = {
    lead_id: null, task_id: null, sequence_enrollment_id: null,
  };
  const links: Record<string, string | null> = {};

  const fail = async (
    code: string, message: string,
    fields?: Record<string, string>, submissionId?: string | null
  ): Promise<FlowResult<EnquiryData>> => {
    await finishSubmission(svc, submissionId ?? null, {
      status: "failed", ids, links, steps: log.steps, emails, error: message,
    });
    return {
      ok: false, submissionId: submissionId ?? null, ids, links, emails,
      steps: log.steps, error: { code, message, ...(fields ? { fields } : {}) },
    };
  };

  const guard = await guardPublicSubmission(svc, {
    orgId, flow: "enquiry", pageId: payload.pageId,
    honeypot: payload.honeypot, startedAt: payload.startedAt,
    rateLimit: options?.rateLimit,
  });
  if (guard.bot) {
    return { ok: false, bot: true, submissionId: null, ids, links, emails,
      steps: log.steps,
      error: { code: "rejected", message: "Submission rejected." } };
  }
  if (guard.rateLimited) {
    return fail("rate",
      "You've sent a few enquiries already — please wait a little while, or contact us directly.");
  }
  const consent = consentError(payload, options);
  if (consent) return fail("consent", consent, { consent });

  const fieldErrors = validateEnquiryPayload(payload);
  if (Object.keys(fieldErrors).length) {
    return fail("validation", "Please check the highlighted fields.", fieldErrors);
  }
  const name = cleanText(payload.name, 120);
  const phone = cleanText(payload.phone, 20)
    ? normalizeIndianPhone(payload.phone) : null;
  const email = cleanText(payload.email, 254) ? cleanEmail(payload.email) : null;
  const message = cleanText(payload.message, 2000) || null;
  const company = cleanText(payload.company, 120) || null;
  const utm = {
    source: cleanText(payload.utmSource, 80) || null,
    medium: cleanText(payload.utmMedium, 80) || null,
    campaign: cleanText(payload.utmCampaign, 80) || null,
    term: cleanText(payload.utmTerm, 80) || null,
    content: cleanText(payload.utmContent, 80) || null,
  };

  const claim = await claimSubmission(svc, {
    orgId, flow: "enquiry", pageId: payload.pageId,
    idempotencyKey: payload.idempotencyKey,
    payloadSummary: {
      ...(payload.isTest ? { is_test: true } : {}),
      name, email, phone: phone?.e164 ?? null, company,
      message: message?.slice(0, 500) ?? null,
      utm, consent: payload.consent ?? null,
    },
  });
  if (claim.duplicate) return duplicateResult<EnquiryData>(claim);
  if (claim.tableMissing) {
    log.skip("submission_record",
      "page_flow_submissions not migrated yet; QA record + hard idempotency unavailable (20261219200000).");
  } else {
    log.ok("submission_record", claim.clientKeySupplied
      ? "Idempotency key claimed."
      : "No client idempotency key supplied; generated one (double-submit protection needs the form to send a stable key).");
  }

  const org = await loadOrgContext(svc, orgId);
  if (!org) {
    log.fail("org_lookup", "Workspace not found.");
    return fail("unavailable", "This page is unavailable right now.",
      undefined, claim.submissionId);
  }

  // Assignment rules (existing round-robin by source).
  let assignee: string | null = null;
  try {
    const { pickAssignee } = await import("../assignment");
    assignee = await pickAssignee(orgId, "website");
  } catch {
    assignee = null;
  }
  if (assignee) log.ok("assignment", "Assigned by workspace assignment rules.");
  else log.skip("assignment", "No active assignment rule for website leads.");

  // Dedupe: email first (unique index), then phone last-10.
  let existing: LeadRow | null = null;
  let matchedBy: "email" | "phone" | null = null;
  if (email) {
    const { data } = await svc.from("leads")
      .select("id, email, phone, company, owner_id, score")
      .eq("org_id", orgId).ilike("email", escapeLike(email))
      .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
    if (data) { existing = data as LeadRow; matchedBy = "email"; }
  }
  if (!existing && phone) {
    const { data } = await svc.from("leads")
      .select("id, email, phone, company, owner_id, score")
      .eq("org_id", orgId).ilike("phone", `%${phone.national}`)
      .limit(20).then((r) => r, () => ({ data: null }));
    const hit = ((data ?? []) as LeadRow[]).find(
      (r) => normalizeIndianPhone(r.phone)?.national === phone.national);
    if (hit) { existing = hit; matchedBy = "phone"; }
  }

  const { score, band } = scoreLead({
    source: "website", status: "new",
    hasEmail: !!email, hasPhone: !!phone, hasCompany: !!company,
    daysSinceCreated: 0, activityCount: 0, lastActivityDaysAgo: 0,
  });

  let leadId: string | null = null;
  let leadAction: "created" | "updated" = "created";
  if (existing) {
    leadId = existing.id;
    leadAction = "updated";
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (!existing.email && email) patch.email = email;
    if (!existing.phone && phone) patch.phone = phone.e164;
    if (!existing.company && company) patch.company = company;
    if (!existing.owner_id && assignee) patch.owner_id = assignee;
    if (typeof existing.score === "number" && score > existing.score) {
      patch.score = score;
      patch.rating = band;
    }
    if (payload.consent != null) patch.whatsapp_opt_in = payload.consent;
    const { error } = await svc.from("leads").update(patch)
      .eq("org_id", orgId).eq("id", leadId)
      .then((r) => r, () => ({ error: { message: "update failed" } }));
    if (error && isMissingColumnError(error as never) &&
        "whatsapp_opt_in" in patch) {
      delete patch.whatsapp_opt_in;
      await svc.from("leads").update(patch)
        .eq("org_id", orgId).eq("id", leadId)
        .then(() => undefined, () => undefined);
    } else if (error) {
      log.fail("lead_update", error.message ?? "lead update failed");
    }
    log.ok("lead_dedupe",
      `Returning enquirer matched by ${matchedBy}; existing lead updated, no duplicate created.`);
  } else {
    const { firstName, lastName } = splitName(name);
    const full: Record<string, unknown> = {
      org_id: orgId, first_name: firstName, last_name: lastName,
      company, email, phone: phone?.e164 ?? null,
      source: "website", status: "new", rating: band, score,
      owner_id: assignee,
      utm_source: utm.source, utm_medium: utm.medium,
      utm_campaign: utm.campaign,
      page_id: payload.pageId ?? null,
      ...(payload.consent != null
        ? { whatsapp_opt_in: payload.consent } : {}),
    };
    const noMedium = { ...full };
    delete noMedium.utm_medium;
    const noPage = { ...noMedium };
    delete noPage.page_id;
    const legacy = { ...noPage };
    delete legacy.utm_source;
    delete legacy.utm_campaign;
    delete legacy.whatsapp_opt_in;
    const inserted = await insertWithFallback(
      svc, "leads", [full, noMedium, noPage, legacy]);
    if (inserted.data) {
      leadId = String(inserted.data.id);
      log.ok("lead_create", inserted.variant === 0
        ? "CRM lead created (source: Website, with UTM + page attribution)."
        : "CRM lead created without some attribution columns (migration pending).");
    } else if (isUniqueViolation(inserted.error) && email) {
      const { data: raced } = await svc.from("leads").select("id")
        .eq("org_id", orgId).ilike("email", escapeLike(email))
        .maybeSingle().then((r) => r, () => ({ data: null }));
      if (raced) {
        leadId = String((raced as { id: string }).id);
        leadAction = "updated";
        log.ok("lead_dedupe", "Concurrent submit created the lead first; reusing it.");
      }
    }
    if (!leadId) {
      log.fail("lead_create", inserted.error?.message ?? "lead insert failed");
      return fail("unavailable",
        "Sorry, we couldn't send your enquiry just now. Please try again in a moment.",
        undefined, claim.submissionId);
    }
  }
  ids.lead_id = leadId;
  links.lead = dashboardLinks.lead(leadId);
  const assignedTo = assignee ?? existing?.owner_id ?? null;

  // Consent: explicit opt-in clears a prior suppression (same rule as
  // newsletter/form subscriber flows); no consent = no marketing.
  if (payload.consent === true && email) {
    await svc.from("email_suppressions").delete()
      .eq("org_id", orgId).ilike("email", escapeLike(email))
      .then(() => undefined, () => undefined);
    log.ok("consent", "Consent recorded; prior opt-out cleared.");
  } else if (payload.consent === false) {
    log.ok("consent", "No marketing consent; cadence enrolment will be skipped.");
  }

  // Message (+ UTM term/content, which have no columns) as a CRM note.
  const noteParts = [
    message ? `Website enquiry: ${message}` : "Website enquiry (no message).",
    utm.term || utm.content
      ? `UTM term/content: ${[utm.term, utm.content].filter(Boolean).join(" / ")}`
      : "",
  ].filter(Boolean);
  const { error: noteError } = await svc.from("notes").insert({
    org_id: orgId, related_type: "lead", related_id: leadId,
    body: noteParts.join("\n").slice(0, 2000),
  }).then((r) => r, () => ({ error: { message: "insert failed" } }));
  if (noteError) log.fail("lead_note", noteError.message ?? "note insert failed");
  else log.ok("lead_note", "Enquiry message saved on the lead timeline.");

  // Follow-up task +24h.
  const recipients = await ownerRecipients(svc, orgId);
  const taskOwner = assignedTo ?? recipients[0]?.profileId ?? null;
  const taskInsert = await insertWithFallback(svc, "tasks", [{
    org_id: orgId, owner_id: taskOwner,
    title: `Follow up website enquiry from ${name}`.slice(0, 200),
    description: [
      phone ? `Phone ${phone.e164}` : "",
      email ? `Email ${email}` : "",
      company ? `Company ${company}` : "",
      message ?? "",
    ].filter(Boolean).join("\n"),
    due_at: new Date(Date.now() + 24 * 3600000).toISOString(),
    priority: "high", status: "open",
    related_type: "lead", related_id: leadId,
  }]);
  if (taskInsert.data) {
    ids.task_id = String(taskInsert.data.id);
    links.task = dashboardLinks.tasks();
    log.ok("follow_up_task",
      `Follow-up task created for +24h${taskOwner ? "" : " (unassigned — no assignee/owner found)"}.`);
  } else {
    log.fail("follow_up_task", taskInsert.error?.message ?? "task insert failed");
  }

  // Cadence enrolment (consent + configured sequence + not suppressed).
  let enrollmentId: string | null = null;
  const configuredSequenceId = cleanText(payload.sequenceId, 60) ||
    cleanText(org.settings.enquiry_sequence_id, 60) ||
    cleanText(org.settings.cadence_sequence_id, 60) || null;
  if (!configuredSequenceId) {
    log.skip("cadence_enrollment",
      "No enquiry cadence configured (set organizations.settings.enquiry_sequence_id or pass sequenceId).");
  } else if (!email) {
    log.skip("cadence_enrollment", "No email address to enrol.");
  } else if (payload.consent !== true) {
    log.skip("cadence_enrollment",
      "Marketing consent was not given, so the enquirer was not enrolled.");
  } else {
    const { data: sequence } = await svc.from("sequences")
      .select("id, status").eq("id", configuredSequenceId)
      .eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!sequence || (sequence as { status: string }).status !== "active") {
      log.skip("cadence_enrollment",
        "Configured cadence was not found or is paused.");
    } else {
      const { data: suppressed } = await svc.from("email_suppressions")
        .select("id").eq("org_id", orgId).ilike("email", escapeLike(email))
        .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
      let doNotContact = false;
      try {
        const { isDoNotContact } = await import("../do-not-contact");
        doNotContact = await isDoNotContact(svc as never, orgId, { email });
      } catch {
        doNotContact = false;
      }
      if (suppressed || doNotContact) {
        log.skip("cadence_enrollment",
          "Address is suppressed / do-not-contact; not enrolled.");
      } else {
        const { data: firstStep } = await svc.from("sequence_steps")
          .select("delay_days").eq("sequence_id", configuredSequenceId)
          .eq("position", 0).maybeSingle()
          .then((r) => r, () => ({ data: null }));
        const delayDays = Number(
          (firstStep as { delay_days?: number } | null)?.delay_days ?? 0);
        const enrolled = await insertWithFallback(svc, "sequence_enrollments", [{
          org_id: orgId, sequence_id: configuredSequenceId,
          lead_id: leadId, email, name,
          next_send_at: new Date(
            Date.now() + delayDays * 86400000).toISOString(),
          status: "active",
        }]);
        if (enrolled.data) {
          enrollmentId = String(enrolled.data.id);
          ids.sequence_enrollment_id = enrollmentId;
          log.ok("cadence_enrollment",
            `Enrolled in cadence; first step in ${delayDays} day(s).`);
        } else if (isUniqueViolation(enrolled.error)) {
          log.skip("cadence_enrollment",
            "Already enrolled in this cadence; no duplicate enrolment.");
        } else {
          log.fail("cadence_enrollment",
            enrolled.error?.message ?? "enrolment failed");
        }
      }
    }
  }

  // Auto-reply + owner alert. Sender identity = website/business
  // name (page title first), reply-to the owner — never the raw
  // workspace name.
  const sender = await loadSenderIdentity(svc, orgId,
    { pageId: payload.pageId });
  const business = sender.businessName;
  if (email) {
    const sent = await sendFlowEmail(svc, orgId, {
      kind: "enquiry_auto_reply",
      to: email,
      subject: `Thanks for your enquiry — ${business}`,
      bodyHtml: `
        <p>Hi ${escapeHtml(name)}, thanks for reaching out to <b>${escapeHtml(business)}</b>.</p>
        <p>We've received your enquiry and will get back to you within one business day.</p>
        ${message ? `<p style="color:#64748b">Your message: ${escapeHtml(message)}</p>` : ""}`,
      text: `Hi ${name}, thanks for reaching out to ${business}. ` +
        "We've received your enquiry and will get back to you within one business day.",
      relatedType: "lead",
      relatedId: leadId,
      sender,
    });
    emails.push(sent);
    if (sent.status === "sent") log.ok("auto_reply_email", `Auto-reply sent to ${email}.`);
    else log.fail("auto_reply_email", sent.error ?? sent.status);
  } else {
    log.skip("auto_reply_email", "No email supplied; follow-up is by phone.");
    emails.push({ kind: "enquiry_auto_reply", to: "",
      status: "skipped", error: "no email supplied" });
  }

  await alertOwners(svc, orgId, log, emails, {
    kind: "enquiry_owner_alert",
    subject: `New website enquiry — ${name}`,
    bodyHtml: `
      <p><b>${escapeHtml(name)}</b>${company ? ` from ${escapeHtml(company)}` : ""} just enquired on your website.</p>
      <p>${[phone?.e164, email].filter(Boolean).map((v) => escapeHtml(v!)).join(" · ")}</p>
      ${message ? `<p>${escapeHtml(message)}</p>` : ""}
      <p style="color:#64748b">Source: Website${utm.source ? ` · ${escapeHtml(utm.source)}` : ""}${utm.campaign ? ` / ${escapeHtml(utm.campaign)}` : ""}. A follow-up task is set for tomorrow.</p>`,
    text: `New website enquiry from ${name} (${[phone?.e164, email].filter(Boolean).join(", ")}). ${message ?? ""}`,
    notifyTitle: "New website enquiry",
    notifyBody: `${name}${company ? ` · ${company}` : ""} — follow up within 24h`,
    link: dashboardLinks.lead(leadId),
    relatedType: "lead",
    relatedId: leadId,
    sender: { ...sender, replyTo: email },
  });

  const emitOutcome = await emitFlowEvents(svc, orgId, payload.isTest === true, [
    leadAction === "created"
      ? flowEvent("lead.created", "lead", leadId, {
          flow: "enquiry", name, email, phone: phone?.e164 ?? null,
          company, source: "website",
        })
      : flowEvent("lead.updated", "lead", leadId, {
          flow: "enquiry", name, email, phone: phone?.e164 ?? null,
          company, source: "website", returning_enquirer: true,
        }, `lead-updated:${leadId}:${claim.idempotencyKey}`),
    ids.task_id
      ? flowEvent("task.created", "task", ids.task_id, {
          flow: "enquiry", lead_id: leadId,
        })
      : null,
  ]);
  if (emitOutcome.skippedTest)
    log.skip("domain_events", "QA/test submission — workflows/webhooks not fired.");
  else if (flowEmitWarning(emitOutcome))
    log.fail("domain_events", flowEmitWarning(emitOutcome)!);
  else if (emitOutcome.emitted)
    log.ok("domain_events", `${emitOutcome.emitted} domain event(s) emitted via outbox.`);

  await finishSubmission(svc, claim.submissionId, {
    status: log.hasFailures ? "partial" : "completed",
    ids, links, steps: log.steps, emails,
  });

  return {
    ok: true,
    submissionId: claim.submissionId,
    ids, links, emails, steps: log.steps,
    data: {
      leadId, leadAction, assignedTo,
      followUpTaskId: ids.task_id,
      sequenceEnrollmentId: enrollmentId,
      idempotencyKey: claim.idempotencyKey,
    },
  };
}
