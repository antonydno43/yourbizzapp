"use server";

/**
 * Public web-to-lead form submission.
 * This is an unauthenticated endpoint, so it is defended in depth:
 * honeypot field + minimum fill time (bots), per-IP rate limiting,
 * strict input validation/length caps, and writes through the
 * service client only after the form is verified active. Bots get a
 * fake success so they learn nothing.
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

export async function submitWebForm(slug: string, formData: FormData) {
  const safeSlug = cleanText(slug, 120);
  const returnTo = cleanText(formData.get("return_to"), 60);
  const base = returnTo === "widget" ? `/widget/${safeSlug}` : `/f/${safeSlug}`;
  const done = () => redirect(`${base}?sent=1`);

  let svc;
  try {
    svc = await createServiceClient();
  } catch {
    redirect(`${base}?error=unavailable`);
  }

  const { data: formRow } = await svc
    .from("web_forms")
    .select("id, org_id, is_active, fields, closes_at, submission_limit")
    .eq("slug", safeSlug)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const form = formRow ?? (await svc.from("web_forms")
    .select("id, org_id, is_active").eq("slug", safeSlug).maybeSingle()).data as
    { id: string; org_id: string; is_active: boolean; fields?: unknown;
      closes_at?: string | null; submission_limit?: number | null } | null;
  if (!form || !form.is_active) {
    redirect(`${base}?error=closed`);
  }

  const bot = looksLikeBot({
    honeypot: formData.get(HONEYPOT_FIELD),
    startedAt: formData.get(STARTED_AT_FIELD),
  });
  const withinLimit = await rateLimitRequest(`web-form:${safeSlug}`, 5, 10 * 60 * 1000);
  if (bot || !withinLimit) {
    // Log the attempt (no IPs, no secrets) and fake success.
    await svc.from("security_events").insert({
      org_id: form.org_id,
      kind: bot ? "honeypot_tripped" : "rate_limited",
      detail: { surface: "web_form", slug: safeSlug },
    }).then(() => undefined, () => undefined);
    done();
  }

  // Builder-defined fields: collect ans_<id>, map onto lead columns,
  // validate required, compute quiz score.
  const builderFields = (Array.isArray(form.fields) ? form.fields : []) as {
    id: string; type: string; label: string; required?: boolean;
    mapTo?: string; correctOption?: string; points?: number;
  }[];
  const answers: Record<string, string> = {};
  let quizScore: number | null = null;
  const mapped: Record<string, string> = {};
  for (const field of builderFields) {
    const raw = formData.get(`ans_${field.id}`);
    const value = typeof raw === "string"
      ? (raw.startsWith("data:image") ? raw.slice(0, 200000) : cleanText(raw, 2000))
      : "";
    if (value) answers[field.id] = value;
    if (field.mapTo && value && !mapped[field.mapTo]) mapped[field.mapTo] = value;
    if (field.correctOption) {
      quizScore = (quizScore ?? 0) +
        (value.toLowerCase() === field.correctOption.toLowerCase()
          ? (field.points ?? 1) : 0);
    }
  }
  const missingRequired = builderFields.some(
    (f) => f.required && !answers[f.id] &&
      !["heading", "description", "divider", "page_break", "unique_id"].includes(f.type));
  if (builderFields.length > 0 && missingRequired) {
    redirect(`${base}?error=invalid`);
  }
  if (form.closes_at && new Date(form.closes_at).getTime() < Date.now()) {
    redirect(`${base}?error=closed`);
  }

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
          .filter((f) => answers[f.id] && !answers[f.id].startsWith("data:image"))
          .map((f) => `${f.label}: ${answers[f.id]}`)
          .join("\n").slice(0, 1000) || null
      : null);
  const utmSource = cleanText(formData.get("utm_source"), 80) || null;
  const utmCampaign = cleanText(formData.get("utm_campaign"), 80) || null;
  if (builderFields.length === 0 &&
      (!name || (email && !isValidEmail(email)) || (!email && !phone))) {
    redirect(`${base}?error=invalid`);
  }
  if (email && !isValidEmail(email)) redirect(`${base}?error=invalid`);
  const safeName = name || "Form respondent";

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

  // Create the lead; a duplicate email reuses the existing lead
  // instead of erroring (unique index on org + lower(email)).
  let leadId: string | null = null;
  const ownerId = await pickAssignee(form.org_id, "website");
  const { data: lead, error: leadError } = await svc
    .from("leads")
    .insert({
      org_id: form.org_id,
      first_name: firstName,
      last_name: rest.join(" ") || "-",
      company,
      email,
      phone,
      source: utmSource ? `website:${utmSource}`.slice(0, 40) : "website",
      owner_id: ownerId,
      rating: band,
      score,
      utm_source: utmSource,
      utm_campaign: utmCampaign,
    })
    .select("id")
    .single();
  if (lead) {
    leadId = lead.id;
  } else if (leadError && /utm_/.test(leadError.message)) {
    const retry = await svc.from("leads").insert({
      org_id: form.org_id, first_name: firstName,
      last_name: rest.join(" ") || "-", company, email, phone,
      source: "website", owner_id: ownerId, rating: band, score,
    }).select("id").single();
    leadId = retry.data?.id ?? null;
  } else if (leadError && email) {
    const { data: existing } = await svc
      .from("leads")
      .select("id")
      .eq("org_id", form.org_id)
      .ilike("email", email)
      .maybeSingle();
    leadId = existing?.id ?? null;
  }

  // Lead magnet: auto-email the promised download.
  try {
    if (email) {
      const { data: formFull } = await svc.from("web_forms")
        .select("lead_magnet_url, name").eq("id", form.id).maybeSingle();
      if (formFull?.lead_magnet_url) {
        const { sendEmail, emailShell, isEmailConfigured } = await import("@/lib/email");
        if (isEmailConfigured()) {
          await sendEmail({
            to: email,
            subject: `Your download from ${formFull.name}`,
            html: emailShell("Your download",
              `<p>Thanks for your enquiry. Here is your download:</p>
               <p><a href="${formFull.lead_magnet_url}">Download now</a></p>`),
          });
        }
      }
    }
  } catch { /* lead magnet is best-effort */ }

  await fireOutboundWebhooks(form.org_id, "form.submitted", {
    name, email, phone, company, message,
  });

  const submission = {
    org_id: form.org_id,
    form_id: form.id,
    lead_id: leadId,
    name: safeName,
    email,
    phone,
    company,
    message,
    answers,
    score: quizScore,
  };
  const { error: subError } = await svc.from("form_submissions").insert(submission);
  if (subError) {
    // Pre-migration fallback: store without answers/score.
    const { answers: _a, score: _s, ...legacy } = submission;
    void _a; void _s;
    await svc.from("form_submissions").insert(legacy)
      .then(() => undefined, () => undefined);
  }

  if (leadId && message) {
    await svc.from("notes").insert({
      org_id: form.org_id,
      related_type: "lead",
      related_id: leadId,
      body: `Web form message: ${message}`,
    }).then(() => undefined, () => undefined);
  }

  // Notify workspace owners/admins in-app (best-effort).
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
          title: "New web form lead",
          body: `${name}${company ? ` from ${company}` : ""} just submitted your form.`,
          link: leadId ? `/dashboard/leads/${leadId}` : "/dashboard/leads",
        }))
      );
    }
  } catch {
    /* notification is best-effort */
  }

  done();
}
