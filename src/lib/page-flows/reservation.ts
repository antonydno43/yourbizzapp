/**
 * Flow 3 — Table reservation from a public page.
 *
 * Pipeline (each step reported, partial failures never hidden):
 *   guard -> validate (date/time read as Asia/Kolkata) ->
 *   idempotency claim -> upsert Contact -> Calendar event
 *   (appointments — the table the Calendar page already reads; no
 *   second calendar) -> staff preparation Task -> Approval request
 *   for parties of 8+ -> customer confirmation email + owner alert.
 *
 * .ics: attached to the customer confirmation email as
 * reservation-<date>.ics (email.ts supports attachments, wired
 * through common.ts sendFlowEmail), plus an "Add to Google
 * Calendar" link; the ICS is also returned in data.ics.
 *
 * Large parties: the appointment is booked, but the customer wording
 * is honest — "received, we'll confirm shortly" — while the approval
 * is pending, instead of a fake instant confirmation.
 */

import {
  StepLog, alertOwners, claimSubmission, cleanEmail, cleanText,
  consentError, dashboardLinks, duplicateResult, escapeHtml,
  finishSubmission, guardPublicSubmission, insertWithFallback,
  isUniqueViolation, isValidEmail, loadOrgContext,
  normalizeIndianPhone, ownerRecipients, sendFlowEmail, upsertContact,
  type FlowEmail, type FlowOptions, type FlowResult,
  type PublicPayloadBase, type Svc,
} from "./common.ts";
import { loadSenderIdentity } from "../email-identity.ts";
import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

export interface ReservationPayload extends PublicPayloadBase {
  name: string;
  phone: string;
  email?: string | null;
  /** YYYY-MM-DD, interpreted in Asia/Kolkata. */
  date: string;
  /** HH:MM (24h), Asia/Kolkata. */
  time: string;
  partySize: number;
  occasion?: string | null;
  requests?: string | null;
  durationMinutes?: number | null;
}

export interface ReservationData {
  appointmentId: string;
  startsAt: string;
  endsAt: string;
  partySize: number;
  confirmationState: "confirmed" | "pending_approval";
  approvalId: string | null;
  taskId: string | null;
  /** RFC 5545 calendar file content for download / attachment. */
  ics: string;
  icsFilename: string;
  googleCalendarUrl: string;
  idempotencyKey: string;
}

/** Parties at/above this size need staff approval. */
export const LARGE_PARTY_THRESHOLD = 8;

export function validateReservationPayload(
  payload: ReservationPayload,
  now: Date = new Date()
): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!cleanText(payload.name, 120)) fields.name = "Please add your name.";
  if (!normalizeIndianPhone(payload.phone)) {
    fields.phone = "Please add a valid 10-digit mobile number.";
  }
  if (cleanText(payload.email, 254) &&
      !isValidEmail(cleanEmail(payload.email))) {
    fields.email = "That email does not look valid.";
  }
  const startsAt = reservationStart(payload.date, payload.time);
  if (!startsAt) {
    fields.date = "Please pick a valid date and time.";
  } else if (startsAt.getTime() <= now.getTime()) {
    fields.date = "That time has already passed — please pick a future slot.";
  } else if (startsAt.getTime() > now.getTime() + 180 * 86400000) {
    fields.date = "Reservations open up to 6 months ahead.";
  }
  const party = Number(payload.partySize);
  if (!Number.isInteger(party) || party < 1 || party > 100) {
    fields.partySize = "Party size must be between 1 and 100.";
  }
  const duration = payload.durationMinutes == null
    ? 90 : Number(payload.durationMinutes);
  if (!Number.isFinite(duration) || duration < 30 || duration > 480) {
    fields.durationMinutes = "Duration must be between 30 and 480 minutes.";
  }
  return fields;
}

/** Parse YYYY-MM-DD + HH:MM as Asia/Kolkata wall time. */
export function reservationStart(date: string, time: string): Date | null {
  const d = cleanText(date, 10);
  const t = cleanText(time, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(t)) return null;
  const [hh, mm] = t.split(":").map(Number);
  if (hh > 23 || mm > 59) return null;
  const parsed = new Date(`${d}T${t}:00+05:30`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function icsEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;")
    .replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function icsStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Build an RFC 5545 .ics for the reservation. */
export function buildReservationIcs(input: {
  uid: string;
  orgName: string;
  guestName: string;
  partySize: number;
  startsAt: Date;
  endsAt: Date;
  occasion?: string | null;
  requests?: string | null;
}): string {
  const summary = `Table reservation at ${input.orgName} — party of ${input.partySize}`;
  const description = [
    `Reservation for ${input.guestName}, party of ${input.partySize}.`,
    input.occasion ? `Occasion: ${input.occasion}.` : "",
    input.requests ? `Requests: ${input.requests}` : "",
  ].filter(Boolean).join("\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//YourBizz//Page Flows//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.uid}@yourbizz`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(input.startsAt)}`,
    `DTEND:${icsStamp(input.endsAt)}`,
    `SUMMARY:${icsEscape(summary)}`,
    `DESCRIPTION:${icsEscape(description)}`,
    `LOCATION:${icsEscape(input.orgName)}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

export function googleCalendarUrl(input: {
  orgName: string; partySize: number; startsAt: Date; endsAt: Date;
}): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `Table reservation at ${input.orgName} — party of ${input.partySize}`,
    dates: `${icsStamp(input.startsAt)}/${icsStamp(input.endsAt)}`,
    details: `Reservation for a party of ${input.partySize} at ${input.orgName}.`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function istLabel(date: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", weekday: "short", day: "numeric",
    month: "short", year: "numeric", hour: "numeric",
    minute: "2-digit", hour12: true,
  }).format(date);
}

export async function submitReservation(
  svc: Svc,
  orgId: string,
  payload: ReservationPayload,
  options?: FlowOptions
): Promise<FlowResult<ReservationData>> {
  const log = new StepLog();
  const emails: FlowEmail[] = [];
  const ids: Record<string, string | null> = {
    contact_id: null, appointment_id: null, task_id: null, approval_id: null,
  };
  const links: Record<string, string | null> = {};

  const fail = async (
    code: string, message: string,
    fields?: Record<string, string>, submissionId?: string | null
  ): Promise<FlowResult<ReservationData>> => {
    await finishSubmission(svc, submissionId ?? null, {
      status: "failed", ids, links, steps: log.steps, emails, error: message,
    });
    return {
      ok: false, submissionId: submissionId ?? null, ids, links, emails,
      steps: log.steps, error: { code, message, ...(fields ? { fields } : {}) },
    };
  };

  const guard = await guardPublicSubmission(svc, {
    orgId, flow: "reservation", pageId: payload.pageId,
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
      "You've sent a few reservation requests already — please wait a little while, or call us directly.");
  }
  const consent = consentError(payload, options);
  if (consent) return fail("consent", consent, { consent });

  const fieldErrors = validateReservationPayload(payload);
  if (Object.keys(fieldErrors).length) {
    return fail("validation", "Please check the highlighted fields.", fieldErrors);
  }
  const name = cleanText(payload.name, 120);
  const phone = normalizeIndianPhone(payload.phone)!;
  const email = cleanText(payload.email, 254) ? cleanEmail(payload.email) : null;
  const partySize = Number(payload.partySize);
  const occasion = cleanText(payload.occasion, 80) || null;
  const requests = cleanText(payload.requests, 1000) || null;
  const startsAt = reservationStart(payload.date, payload.time)!;
  const durationMinutes = payload.durationMinutes == null
    ? 90 : Number(payload.durationMinutes);
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60000);
  const largeParty = partySize >= LARGE_PARTY_THRESHOLD;

  const claim = await claimSubmission(svc, {
    orgId, flow: "reservation", pageId: payload.pageId,
    idempotencyKey: payload.idempotencyKey,
    payloadSummary: {
      ...(payload.isTest ? { is_test: true } : {}),
      name, email, phone: phone.e164, date: payload.date, time: payload.time,
      party_size: partySize, occasion, consent: payload.consent ?? null,
    },
  });
  if (claim.duplicate) return duplicateResult<ReservationData>(claim);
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

  // Contact upsert.
  const contact = await upsertContact(svc, orgId, {
    name, email, phone: phone.e164, lifecycleStage: "lead",
  });
  ids.contact_id = contact.id;
  if (contact.id) {
    links.contact = dashboardLinks.contact(contact.id);
    log.ok("contact_upsert", contact.created
      ? "New contact created."
      : `Matched existing contact by ${contact.matchedBy}.`);
  } else {
    log.fail("contact_upsert", contact.error ?? "contact could not be saved");
  }

  // Calendar event (appointments).
  const service = `Table reservation · party of ${partySize}` +
    (occasion ? ` · ${occasion}` : "");
  const appointmentRow: Record<string, unknown> = {
    org_id: orgId, customer_name: name, phone: phone.e164, email,
    service, starts_at: startsAt.toISOString(), status: "booked",
    contact_id: contact.id, party_size: partySize, occasion, requests,
    ends_at: endsAt.toISOString(), source: "website",
    idempotency_key: claim.idempotencyKey,
  };
  const legacyRow = { ...appointmentRow };
  for (const key of ["contact_id", "party_size", "occasion", "requests",
    "ends_at", "source", "idempotency_key"]) delete legacyRow[key];
  // Requests must survive pre-migration too: fold into service text.
  if (requests) {
    legacyRow.service = `${service} — ${requests}`.slice(0, 300);
  }
  const inserted = await insertWithFallback(
    svc, "appointments", [appointmentRow, legacyRow]);
  if (!inserted.data) {
    if (isUniqueViolation(inserted.error) && claim.clientKeySupplied) {
      const { data: existing } = await svc.from("appointments")
        .select("id").eq("org_id", orgId)
        .eq("idempotency_key", claim.idempotencyKey)
        .maybeSingle().then((r) => r, () => ({ data: null }));
      if (existing) {
        ids.appointment_id = String((existing as { id: string }).id);
        links.calendar = dashboardLinks.calendar();
        log.ok("idempotency",
          "Concurrent duplicate submit; returning the original reservation.");
        await finishSubmission(svc, claim.submissionId, {
          status: "partial", ids, links, steps: log.steps, emails,
        });
        const ics = buildReservationIcs({
          uid: ids.appointment_id, orgName: org.businessName, guestName: name,
          partySize, startsAt, endsAt, occasion, requests,
        });
        return {
          ok: true, duplicate: true, submissionId: claim.submissionId,
          ids, links, emails, steps: log.steps,
          data: {
            appointmentId: ids.appointment_id,
            startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(),
            partySize,
            confirmationState: largeParty ? "pending_approval" : "confirmed",
            approvalId: null, taskId: null, ics,
            icsFilename: `reservation-${payload.date}.ics`,
            googleCalendarUrl: googleCalendarUrl({
              orgName: org.businessName, partySize, startsAt, endsAt }),
            idempotencyKey: claim.idempotencyKey,
          },
        };
      }
    }
    log.fail("calendar_event", inserted.error?.message ?? "appointment insert failed");
    return fail("unavailable",
      "Sorry, we couldn't book your table just now. Please try again in a moment.",
      undefined, claim.submissionId);
  }
  const appointmentId = String(inserted.data.id);
  ids.appointment_id = appointmentId;
  links.calendar = dashboardLinks.calendar();
  log.ok("calendar_event", inserted.variant === 0
    ? `Calendar event booked for ${istLabel(startsAt)} (party of ${partySize}).`
    : "Calendar event booked without reservation detail columns (migration 20261219200000 pending).");

  const recipients = await ownerRecipients(svc, orgId);
  const ownerId = recipients[0]?.profileId ?? null;

  // Staff preparation task (due 2h before, or now if sooner).
  const taskDue = new Date(
    Math.max(Date.now(), startsAt.getTime() - 2 * 3600000));
  const taskInsert = await insertWithFallback(svc, "tasks", [{
    org_id: orgId, owner_id: ownerId,
    title: `Prepare table for ${name} — party of ${partySize} (${istLabel(startsAt)})`.slice(0, 200),
    description: [
      `Reservation via website. Phone ${phone.e164}${email ? `, email ${email}` : ""}.`,
      occasion ? `Occasion: ${occasion}.` : "",
      requests ? `Requests: ${requests}` : "",
      largeParty ? `Large party (${partySize}) — approval requested.` : "",
    ].filter(Boolean).join("\n"),
    due_at: taskDue.toISOString(),
    priority: largeParty ? "urgent" : "high",
    status: "open",
    related_type: contact.id ? "contact" : null,
    related_id: contact.id,
  }]);
  if (taskInsert.data) {
    ids.task_id = String(taskInsert.data.id);
    links.task = dashboardLinks.tasks();
    log.ok("staff_task", `Preparation task created${ownerId ? " for the owner" : " (unassigned — no owner/admin found)"}.`);
  } else {
    log.fail("staff_task", taskInsert.error?.message ?? "task insert failed");
  }

  // Approval for large parties.
  let approvalId: string | null = null;
  if (largeParty) {
    const approvalBase = {
      org_id: orgId,
      title: `Large-party reservation: ${name}, party of ${partySize} (${istLabel(startsAt)})`.slice(0, 160),
      detail: [
        `Appointment ${appointmentId}. Phone ${phone.e164}${email ? `, email ${email}` : ""}.`,
        occasion ? `Occasion: ${occasion}.` : "",
        requests ? `Requests: ${requests}` : "",
      ].filter(Boolean).join("\n"),
      requested_by: null,
      status: "pending",
    };
    const approvalInsert = await insertWithFallback(svc, "approvals", [
      { ...approvalBase, kind: "reservation" },
      { ...approvalBase, kind: "other" },
    ]);
    if (approvalInsert.data) {
      approvalId = String(approvalInsert.data.id);
      ids.approval_id = approvalId;
      links.approval = dashboardLinks.approvals();
      log.ok("approval_request", approvalInsert.variant === 0
        ? `Approval requested for party of ${partySize}.`
        : "Approval requested as kind 'other' (reservation kind needs migration 20261219200000).");
    } else {
      log.fail("approval_request",
        approvalInsert.error?.message ?? "approval insert failed");
    }
  } else {
    log.skip("approval_request",
      `Party of ${partySize} is below the ${LARGE_PARTY_THRESHOLD}+ approval threshold.`);
  }

  const confirmationState = largeParty && approvalId
    ? "pending_approval" as const : "confirmed" as const;
  const sender = await loadSenderIdentity(svc, orgId,
    { pageId: payload.pageId });
  const business = sender.businessName;
  const ics = buildReservationIcs({
    uid: appointmentId, orgName: business, guestName: name,
    partySize, startsAt, endsAt, occasion, requests,
  });
  const gcalUrl = googleCalendarUrl({
    orgName: business, partySize, startsAt, endsAt });

  // Customer confirmation email.
  if (email) {
    const heading = confirmationState === "pending_approval"
      ? "Reservation received — we'll confirm shortly"
      : "Your table is booked";
    const sent = await sendFlowEmail(svc, orgId, {
      kind: "reservation_confirmation",
      to: email,
      subject: `${heading} — ${business}, ${istLabel(startsAt)}`,
      bodyHtml: `
        <p>Hi ${escapeHtml(name)},</p>
        <p>${confirmationState === "pending_approval"
          ? `Thanks for your reservation request at <b>${escapeHtml(business)}</b>. For a party of ${partySize} we confirm personally — expect a call or email shortly.`
          : `Your table at <b>${escapeHtml(business)}</b> is booked.`}</p>
        <p><b>${escapeHtml(istLabel(startsAt))}</b> · Party of ${partySize}` +
        `${occasion ? ` · ${escapeHtml(occasion)}` : ""}</p>
        ${requests ? `<p>Your requests: ${escapeHtml(requests)}</p>` : ""}
        <p><a href="${escapeHtml(gcalUrl)}" style="display:inline-block;background:#176b3a;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Add to Google Calendar</a></p>
        <p style="color:#64748b;font-size:13px">A calendar (.ics) file is attached to this email.</p>`,
      text: `${heading} at ${business}. ${istLabel(startsAt)}, party of ${partySize}.` +
        (occasion ? ` Occasion: ${occasion}.` : "") +
        (requests ? ` Requests: ${requests}` : "") +
        `\nAdd to Google Calendar: ${gcalUrl}`,
      attachments: [{
        filename: `reservation-${payload.date}.ics`,
        content: ics, contentType: "text/calendar; method=PUBLISH",
      }],
      relatedType: "appointment",
      relatedId: appointmentId,
      sender,
    });
    emails.push(sent);
    if (sent.status === "sent") {
      log.ok("customer_email",
        `Confirmation sent to ${email} with reservation-${payload.date}.ics attached.`);
    } else {
      log.fail("customer_email", sent.error ?? sent.status);
    }
  } else {
    log.skip("customer_email", "No email supplied; confirmation is by phone only.");
    emails.push({ kind: "reservation_confirmation", to: "",
      status: "skipped", error: "no email supplied" });
  }

  await alertOwners(svc, orgId, log, emails, {
    kind: "reservation_owner_alert",
    subject: `${largeParty ? "Large-party reservation (approval needed)" : "New reservation"} — ${name}, party of ${partySize}, ${istLabel(startsAt)}`,
    bodyHtml: `
      <p><b>${escapeHtml(name)}</b> (${escapeHtml(phone.e164)}${email ? `, ${escapeHtml(email)}` : ""}) booked a table.</p>
      <p><b>${escapeHtml(istLabel(startsAt))}</b> · Party of ${partySize}` +
      `${occasion ? ` · ${escapeHtml(occasion)}` : ""}</p>
      ${requests ? `<p>Requests: ${escapeHtml(requests)}</p>` : ""}
      ${largeParty ? `<p>This is a large party — please approve or call the guest from Approvals.</p>` : ""}`,
    text: `New reservation: ${name} (${phone.e164}), party of ${partySize}, ${istLabel(startsAt)}.`,
    notifyTitle: `New reservation — party of ${partySize}`,
    notifyBody: `${name} · ${istLabel(startsAt)}${largeParty ? " · approval needed" : ""}`,
    link: dashboardLinks.calendar(),
    relatedType: "appointment",
    relatedId: appointmentId,
    sender: { ...sender, replyTo: email },
  });

  const emitOutcome = await emitFlowEvents(svc, orgId, payload.isTest === true, [
    flowEvent("booking.created", "appointment", appointmentId, {
      flow: "reservation", name, email,
      phone: phone.e164, party_size: partySize,
      starts_at: startsAt.toISOString(),
      confirmation_state: confirmationState,
      contact_id: contact.id,
    }),
    contact.created && contact.id
      ? flowEvent("contact.created", "contact", contact.id, {
          flow: "reservation", name, email, phone: phone.e164,
        })
      : null,
    ids.task_id
      ? flowEvent("task.created", "task", ids.task_id, {
          flow: "reservation", appointment_id: appointmentId,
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
      appointmentId,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      partySize, confirmationState,
      approvalId, taskId: ids.task_id,
      ics, icsFilename: `reservation-${payload.date}.ics`,
      googleCalendarUrl: gcalUrl,
      idempotencyKey: claim.idempotencyKey,
    },
  };
}
