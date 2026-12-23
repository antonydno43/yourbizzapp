"use client";

/**
 * Functional form blocks for public pages: reservation, enquiry
 * (visible block-defined fields), catering (conditional + photo),
 * support (+ track-my-ticket + KB FAQ), reviews-submit (stars), and
 * newsletter. All share FlowForm for validation states, honeypot,
 * attribution hidden fields and honest success/failure.
 */

import { useState, useTransition } from "react";
import {
  submitCateringFlow, submitEnquiryFlowAction, submitNewsletterFlow,
  submitReservationFlow, submitReviewFlow, submitSupportFlow,
  trackSupportTicket,
} from "@/app/p/actions";
import { FlowForm, FlowSection } from "./FlowForm";
import {
  ConsentField, FieldControl, SelectField, TextAreaField, TextField, inputCls,
} from "./fields";
import {
  contactError, guestsError, isFutureOrTodayDate, isValidEmail, isValidGstin,
} from "./validate";
import type { FlowBlockContext } from "./types";

const get = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const contact = (fd: FormData, opts?: Parameters<typeof contactError>[1]) =>
  contactError(
    { name: get(fd, "name"), phone: get(fd, "phone"), email: get(fd, "email") },
    opts
  );

/* ---------------- reservation ---------------- */

export function ReservationBlock({
  ctx, heading, sub,
}: { ctx: FlowBlockContext; heading: string; sub?: string }) {
  const today = new Date();
  const minDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      <FlowForm ctx={ctx} flow="reservation" submitLabel="Request reservation"
        action={(fd) => submitReservationFlow(ctx.orgId, ctx.pageId, fd)}
        successExtra={(res) => (
          <>
            {res.ids?.confirmationState === "pending_approval" && (
              <span className="mt-1 block">
                Large parties need our confirmation — we&apos;ll call or WhatsApp you shortly.
              </span>
            )}
            {typeof res.ids?.googleCalendarUrl === "string" &&
              res.ids.googleCalendarUrl.startsWith("https://") && (
              <a href={res.ids.googleCalendarUrl} target="_blank" rel="noreferrer"
                className="mt-2 inline-block rounded-full bg-white px-5 py-2 font-semibold text-emerald-950">
                Add to Google Calendar →
              </a>
            )}
          </>
        )}
        validate={(fd) =>
          contact(fd, { phoneRequired: true }) ??
          (!isFutureOrTodayDate(get(fd, "date"))
            ? "Please choose today or a future date." : null) ??
          (!get(fd, "time") ? "Please choose a time." : null) ??
          guestsError(get(fd, "guests"), 100) ??
          (fd.get("consent") !== "on"
            ? "Please tick the consent box so we can confirm your reservation." : null)
        }>
        <TextField name="name" label="Your name" required autoComplete="name" />
        <TextField name="phone" label="Mobile / WhatsApp (+91)" required type="tel"
          autoComplete="tel" inputMode="tel" placeholder="+91 98765 43210" />
        <TextField name="email" label="Email (optional)" type="email"
          autoComplete="email" className="sm:col-span-2" />
        <TextField name="date" label="Date" required type="date" min={minDate} />
        <TextField name="time" label="Time" required type="time" />
        <TextField name="guests" label="Guests" required type="number" min="1"
          inputMode="numeric" placeholder="2" />
        <SelectField name="seating" label="Seating preference (optional)" options={[
          { value: "indoor", label: "Indoor" },
          { value: "outdoor", label: "Outdoor" },
          { value: "window", label: "Window" },
          { value: "private", label: "Private / family" },
          { value: "no-preference", label: "No preference" },
        ]} />
        <TextField name="occasion" label="Occasion (optional)"
          placeholder="Birthday, anniversary, business…" className="sm:col-span-2" />
        <TextAreaField name="notes" label="Notes (optional)"
          placeholder="High chair, wheelchair access, quiet corner…"
          className="sm:col-span-2" />
        <ConsentField muted={ctx.theme.muted}>
          I agree to be contacted to confirm this reservation.
        </ConsentField>
      </FlowForm>
    </FlowSection>
  );
}

/* ---------------- enquiry (visible block fields) ---------------- */

export function EnquiryBlock({
  ctx, heading, sub, fields, submitLabel = "Send enquiry",
  subject, flow = "enquiry", validateExtra,
}: {
  ctx: FlowBlockContext; heading: string; sub?: string;
  fields: Record<string, unknown>[];
  submitLabel?: string;
  /** Hidden subject line carried into the CRM lead message. */
  subject?: string;
  flow?: string;
  validateExtra?: (fd: FormData) => string | null;
}) {
  const visible = fields.filter((f) => {
    const key = String(f.key ?? f.id ?? "");
    return key && String(f.type ?? "text") !== "hidden";
  });
  const has = (k: string) =>
    visible.some((f) => String(f.key ?? f.id ?? "") === k);
  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      <FlowForm ctx={ctx} flow={flow} submitLabel={submitLabel}
        action={(fd) => submitEnquiryFlowAction(ctx.orgId, ctx.pageId, fd)}
        validate={(fd) => {
          if (has("name") && get(fd, "name").trim().length < 2)
            return "Please add your name.";
          const phone = get(fd, "phone"), email = get(fd, "email");
          if ((has("phone") || has("email")) && !phone.trim() && !isValidEmail(email))
            return "Please add a phone number or a valid email so we can reply.";
          if (phone.trim()) {
            const err = contactError(
              { name: "x y", phone, email }, { nameRequired: false });
            if (err) return err;
          }
          if (!has("consent") && fd.get("consent") !== "on")
            return "Please tick the consent box so we can contact you about your enquiry.";
          return validateExtra?.(fd) ?? null;
        }}>
        {subject && !has("subject") && (
          <input type="hidden" name="subject" value={subject} />
        )}
        {visible.length ? visible.map((f, i) => (
          <div key={String(f.key ?? f.id ?? i)}
            className={["textarea", "message"].includes(String(f.type ?? ""))
              ? "sm:col-span-2" : ""}>
            <FieldControl field={f} />
          </div>
        )) : (
          <>
            <TextField name="name" label="Your name" required autoComplete="name" />
            <TextField name="phone" label="Phone / WhatsApp (+91)" required type="tel"
              autoComplete="tel" inputMode="tel" />
            <TextField name="email" label="Email (optional)" type="email"
              autoComplete="email" className="sm:col-span-2" />
            <TextAreaField name="message" label="Message"
              placeholder="What do you need?" className="sm:col-span-2" />
          </>
        )}
        {!has("consent") && (
          <ConsentField muted={ctx.theme.muted}>
            I agree to be contacted about this enquiry on phone/WhatsApp/email.
          </ConsentField>
        )}
      </FlowForm>
    </FlowSection>
  );
}

/* ---------------- quote + appointment (CRM-lead submits) ----------------
 * Distinct block types so they never dedupe against an enquiry block,
 * but the same real wiring: submitEnquiryFlowAction captures every
 * extra field (service, budget, date, time…) into the CRM lead
 * message + answers. Appointment is an honest REQUEST — the owner
 * confirms the slot; it does not pretend a calendar slot is held. */

export function QuoteBlock({ ctx, heading, sub, fields }: {
  ctx: FlowBlockContext; heading: string; sub?: string;
  fields: Record<string, unknown>[];
}) {
  return (
    <EnquiryBlock ctx={ctx} heading={heading} sub={sub} fields={fields}
      flow="quote" submitLabel="Request quote" subject="Quote request"
      validateExtra={(fd) =>
        get(fd, "service").trim().length < 2
          ? "Please tell us what you need a quote for." : null} />
  );
}

export function AppointmentBlock({ ctx, heading, sub, fields }: {
  ctx: FlowBlockContext; heading: string; sub?: string;
  fields: Record<string, unknown>[];
}) {
  return (
    <EnquiryBlock ctx={ctx} heading={heading} sub={sub} fields={fields}
      flow="appointment" submitLabel="Request appointment"
      subject="Appointment request"
      validateExtra={(fd) => {
        if (get(fd, "service").trim().length < 2)
          return "Please tell us the service or reason for the appointment.";
        if (!isFutureOrTodayDate(get(fd, "date")))
          return "Please choose today or a future date for your appointment.";
        if (!get(fd, "time"))
          return "Please choose a preferred time.";
        return null;
      }} />
  );
}

/* ---------------- catering (conditional + photo) ---------------- */

const MAX_PHOTO_BYTES = 900_000; // server-action body limit headroom

export function CateringBlock({
  ctx, heading, sub,
}: { ctx: FlowBlockContext; heading: string; sub?: string }) {
  const [eventType, setEventType] = useState("");
  const today = new Date();
  const minDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      <FlowForm ctx={ctx} flow="catering" submitLabel="Request catering quote"
        action={(fd) => submitCateringFlow(ctx.orgId, ctx.pageId, fd)}
        validate={(fd) => {
          const base =
            contact(fd, { phoneRequired: true }) ??
            (!get(fd, "event_type") ? "Please choose the event type." : null) ??
            (!isFutureOrTodayDate(get(fd, "event_date"))
              ? "Please choose today or a future event date." : null) ??
            guestsError(get(fd, "guests"), 5000);
          if (base) return base;
          if (get(fd, "event_type") === "corporate" && !get(fd, "company").trim())
            return "Please add your company name for a corporate event.";
          const gstin = get(fd, "gstin").trim();
          if (gstin && !isValidGstin(gstin))
            return "That GSTIN doesn't look right — please check it, or leave it blank.";
          const photo = fd.get("photo");
          if (photo instanceof File && photo.size > 0) {
            if (!photo.type.startsWith("image/"))
              return "The photo must be an image file (JPG, PNG or WebP).";
            if (photo.size > MAX_PHOTO_BYTES)
              return "That photo is too large (max 900 KB) — please choose a smaller one, or submit without it and share it on WhatsApp.";
          }
          if (fd.get("consent") !== "on")
            return "Please tick the consent box so we can send your quote.";
          return null;
        }}>
        <TextField name="name" label="Your name" required autoComplete="name" />
        <TextField name="phone" label="Mobile / WhatsApp (+91)" required type="tel"
          autoComplete="tel" inputMode="tel" placeholder="+91 98765 43210" />
        <TextField name="email" label="Email (optional)" type="email"
          autoComplete="email" className="sm:col-span-2" />
        <SelectField name="event_type" label="Event type" required
          value={eventType} onChange={setEventType} options={[
            { value: "wedding", label: "Wedding" },
            { value: "corporate", label: "Corporate" },
            { value: "birthday", label: "Birthday / party" },
            { value: "housewarming", label: "Housewarming" },
            { value: "other", label: "Other" },
          ]} />
        <TextField name="event_date" label="Event date" required type="date" min={minDate} />
        <TextField name="guests" label="Expected guests" required type="number"
          min="1" inputMode="numeric" placeholder="100" />
        <TextField name="budget" label="Budget per plate (₹, optional)" type="number"
          min="0" inputMode="numeric" placeholder="500" />
        {eventType === "corporate" && (
          <>
            <TextField name="company" label="Company" required />
            <TextField name="gstin" label="GSTIN (optional)"
              placeholder="22AAAAA0000A1Z5" />
          </>
        )}
        {(eventType === "wedding" || eventType === "housewarming") && (
          <TextField name="venue" label="Venue / address" required={eventType === "wedding"}
            placeholder="Hall name, area, city" className="sm:col-span-2" />
        )}
        {eventType && eventType !== "corporate" && eventType !== "wedding" &&
          eventType !== "housewarming" && (
          <TextField name="venue" label="Venue / address (optional)"
            placeholder="Area, city" className="sm:col-span-2" />
        )}
        <SelectField name="cuisine" label="Cuisine preference (optional)" options={[
          { value: "north-indian", label: "North Indian" },
          { value: "south-indian", label: "South Indian" },
          { value: "chinese", label: "Chinese" },
          { value: "continental", label: "Continental" },
          { value: "mixed", label: "Mixed / multi-cuisine" },
        ]} />
        <SelectField name="service_style" label="Service style (optional)" options={[
          { value: "buffet", label: "Buffet" },
          { value: "plated", label: "Plated / served" },
          { value: "live-counters", label: "Live counters" },
          { value: "drop-off", label: "Drop-off only" },
        ]} />
        <label className="block text-left text-sm font-medium sm:col-span-2">
          Photo of the venue or a reference (optional, max 900 KB)
          <span className="mt-1 block">
            <input name="photo" type="file" accept="image/*" className={inputCls} />
          </span>
        </label>
        <TextAreaField name="notes" label="Anything else? (optional)"
          placeholder="Menu wishes, dietary needs, timings…"
          className="sm:col-span-2" />
        <ConsentField muted={ctx.theme.muted}>
          I agree to be contacted with a catering quote.
        </ConsentField>
      </FlowForm>
    </FlowSection>
  );
}

/* ---------------- support + track + KB FAQ ---------------- */

export interface KbFaq { title: string; body: string; category?: string }

function TrackTicket({ ctx }: { ctx: FlowBlockContext }) {
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <form className="mt-6 rounded-2xl border border-black/10 p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const ticket = String(fd.get("ticket") ?? "").trim();
        const contactValue = String(fd.get("contact") ?? "").trim();
        if (!ticket || !contactValue) {
          setFailed(true);
          setOutcome("Please add your ticket number and the email you used.");
          return;
        }
        startTransition(async () => {
          try {
            const res = await trackSupportTicket(ctx.orgId, ctx.pageId, ticket, contactValue);
            setFailed(!res.ok);
            setOutcome(res.message ??
              (res.ok ? "We found your ticket." :
                "We couldn't find a ticket with those details — please check and try again."));
          } catch {
            setFailed(true);
            setOutcome("Sorry, ticket tracking isn't reachable right now — please try again in a moment.");
          }
        });
      }}>
      <h3 className="font-bold" style={{ fontFamily: ctx.theme.headingFont }}>
        Track my ticket
      </h3>
      <div className="mt-3 grid grid-cols-1 gap-3 [&>*]:min-w-0 sm:grid-cols-[1fr_1fr_auto]">
        <label className="block text-left text-sm font-medium">Ticket number *
          <span className="mt-1 block">
            <input name="ticket" required className={inputCls} placeholder="e.g. SUP-XXXXXX" />
          </span>
        </label>
        <label className="block text-left text-sm font-medium">Email used *
          <span className="mt-1 block">
            <input name="contact" type="email" required className={inputCls}
              placeholder="you@example.com" autoComplete="email" />
          </span>
        </label>
        <button type="submit" disabled={pending}
          className="self-end px-5 py-3 font-semibold disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ background: ctx.theme.button, color: ctx.theme.buttonText,
            borderRadius: ctx.theme.radius }}>
          {pending ? "Checking…" : "Track"}
        </button>
      </div>
      {outcome && (
        <p role={failed ? "alert" : "status"} aria-live="polite"
          className={`mt-3 rounded-xl px-4 py-2.5 text-sm font-medium ${
            failed ? "bg-red-100 text-red-800" : "bg-emerald-900 text-yellow-200"}`}>
          {outcome}
        </p>
      )}
    </form>
  );
}

export function SupportBlock({
  ctx, heading, sub, faqs,
}: {
  ctx: FlowBlockContext; heading: string; sub?: string; faqs: KbFaq[];
}) {
  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      {faqs.length > 0 && (
        <div className="mt-5 space-y-3">
          <h3 className="font-bold" style={{ fontFamily: ctx.theme.headingFont }}>
            Frequently asked
          </h3>
          {faqs.map((f, i) => (
            <details key={`${f.title}-${i}`} className="rounded-2xl border border-black/10 p-4">
              <summary className="cursor-pointer font-medium">{f.title}</summary>
              <p className="mt-2 whitespace-pre-line" style={{ color: ctx.theme.muted }}>
                {f.body}
              </p>
            </details>
          ))}
        </div>
      )}
      <FlowForm ctx={ctx} flow="support" submitLabel="Send support request"
        action={(fd) => submitSupportFlow(ctx.orgId, ctx.pageId, fd)}
        validate={(fd) =>
          contact(fd, { emailRequired: true }) ??
          (!get(fd, "subject").trim() ? "Please add a short subject." : null) ??
          (get(fd, "message").trim().length < 10
            ? "Please describe the issue in a little more detail." : null) ??
          (fd.get("consent") !== "on"
            ? "Please tick the consent box so we can reply to you." : null)
        }
        successExtra={(res) => {
          const num = res.ids?.ticketCode ?? res.ids?.ticketNumber ?? res.ids?.ticket_number ?? res.ids?.ticketId;
          return num ? (
            <span className="mt-1 block">
              Your ticket number is <strong>{String(num)}</strong> — use it below to track progress.
            </span>
          ) : null;
        }}>
        <TextField name="name" label="Your name" required autoComplete="name" />
        <TextField name="email" label="Email" required type="email" autoComplete="email" />
        <TextField name="phone" label="Phone / WhatsApp (optional)" type="tel"
          autoComplete="tel" inputMode="tel" />
        <SelectField name="category" label="Category" required options={[
          { value: "order", label: "Order issue" },
          { value: "billing", label: "Billing / payment" },
          { value: "booking", label: "Booking / reservation" },
          { value: "feedback", label: "Feedback" },
          { value: "other", label: "Other" },
        ]} />
        <TextField name="subject" label="Subject" required className="sm:col-span-2"
          placeholder="Short summary of the issue" />
        <SelectField name="priority" label="Priority" options={[
          { value: "low", label: "Low" },
          { value: "medium", label: "Medium" },
          { value: "high", label: "High" },
          { value: "urgent", label: "Urgent" },
        ]} />
        <TextField name="order_number" label="Order / booking number (optional)" />
        <TextAreaField name="message" label="How can we help?" required rows={4}
          className="sm:col-span-2" />
        <ConsentField muted={ctx.theme.muted}>
          I agree to be contacted about this support request.
        </ConsentField>
      </FlowForm>
      <TrackTicket ctx={ctx} />
    </FlowSection>
  );
}

/* ---------------- reviews-submit ---------------- */

export function ReviewSubmitBlock({
  ctx, heading, sub,
}: { ctx: FlowBlockContext; heading: string; sub?: string }) {
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      <FlowForm ctx={ctx} flow="reviews" submitLabel="Submit review"
        action={(fd) => { fd.set("rating", String(rating)); return submitReviewFlow(ctx.orgId, ctx.pageId, fd); }}
        validate={(fd) =>
          (rating < 1 ? "Please tap the stars to rate us." : null) ??
          contact(fd, {}) ??
          (get(fd, "review").trim().length < 3
            ? "Please write a few words about your experience." : null) ??
          (fd.get("consent") !== "on"
            ? "Please tick the consent box so we can publish your review." : null)
        }
        onSuccess={() => setRating(0)}>
        <div className="sm:col-span-2">
          <span className="text-sm font-medium">Your rating *</span>
          <div className="mt-1 flex gap-1" role="radiogroup" aria-label="Star rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} type="button" role="radio" aria-checked={rating === n}
                aria-label={`${n} star${n === 1 ? "" : "s"}`}
                onClick={() => setRating(n)}
                onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(0)}
                className="text-4xl leading-none focus-visible:outline-2 focus-visible:outline-offset-2"
                style={{ color: (hover || rating) >= n ? ctx.theme.primary : "#cbd5e1" }}>
                ★
              </button>
            ))}
          </div>
        </div>
        <TextField name="name" label="Your name" required autoComplete="name" />
        <TextField name="email" label="Email (optional, not published)" type="email"
          autoComplete="email" />
        <TextAreaField name="review" label="Your review" required rows={4}
          placeholder="What did you love? What could be better?"
          className="sm:col-span-2" />
        <ConsentField muted={ctx.theme.muted}>
          I agree that {ctx.brand} may publish this review with my name.
        </ConsentField>
      </FlowForm>
    </FlowSection>
  );
}

/* ---------------- newsletter ---------------- */

export function NewsletterBlock({
  ctx, heading, sub, withName = false,
}: {
  ctx: FlowBlockContext; heading: string; sub?: string; withName?: boolean;
}) {
  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      <FlowForm ctx={ctx} flow="newsletter" submitLabel="Subscribe"
        action={(fd) => submitNewsletterFlow(ctx.orgId, ctx.pageId, fd)}
        validate={(fd) =>
          (!isValidEmail(get(fd, "email")) ? "Please add a valid email address." : null) ??
          (fd.get("consent") !== "on"
            ? "Please tick the consent box to subscribe." : null)
        }>
        {withName && (
          <TextField name="name" label="Your name" autoComplete="name"
            className="sm:col-span-2" />
        )}
        <TextField name="email" label="Email for our newsletter" required type="email"
          autoComplete="email" placeholder="you@example.com" className="sm:col-span-2" />
        <ConsentField muted={ctx.theme.muted}>
          I agree to receive occasional emails from {ctx.brand}. Unsubscribe anytime.
        </ConsentField>
      </FlowForm>
    </FlowSection>
  );
}
