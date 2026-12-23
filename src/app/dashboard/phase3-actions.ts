"use server";

/** Phases 12-15 actions: prefs, feedback, templates, retention. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { writeFailure } from "@/lib/write-check";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

/* Phase 12: per-user dashboard preferences */
export async function saveUserPrefs(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: existing } = await supabase.from("user_prefs")
    .select("prefs").eq("profile_id", org.userId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const prefs = {
    ...((existing?.prefs ?? {}) as Record<string, unknown>),
    hidePulse: formData.get("hide_pulse") === "on",
    hideChecklist: formData.get("hide_checklist") === "on",
    compactLists: formData.get("compact_lists") === "on",
  };
  const result = await supabase.from("user_prefs").upsert(
    { profile_id: org.userId, prefs, updated_at: new Date().toISOString() },
    { onConflict: "profile_id" }
  ).select("profile_id");
  const failure = writeFailure(result, "Could not save preferences");
  if (failure) redirect("/dashboard/settings?error=" + encodeURIComponent(
    `${failure} Nothing was saved.`));
  revalidatePath("/dashboard");
  redirect("/dashboard/settings?done=" + encodeURIComponent("Preferences saved."));
}

/* Phase 12: inline lead status edit */
export async function inlineLeadStatus(formData: FormData) {
  const org = await ctx();
  const id = cleanText(formData.get("lead_id"), 60);
  const status = cleanText(formData.get("status"), 30);
  // "converted" only via Convert (creates contact/account); an inline
  // status flip would strand the lead with no converted records.
  if (!["new", "contacted", "qualified", "unqualified", "converted"].includes(status)) {
    throw new Error("Invalid status. Nothing was changed.");
  }
  if (org.role === "viewer") throw new Error("Viewers cannot change leads. Nothing was changed.");
  const supabase = await createClient();
  const { data: lead } = await supabase.from("leads")
    .select("status, first_response_at").eq("id", id).eq("org_id", org.orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (!lead) throw new Error("Lead not found in this workspace. Nothing was changed.");
  if (status === "converted" && lead.status !== "converted")
    throw new Error("Use Convert on the lead page to convert — inline status cannot create the contact/account. Nothing was changed.");
  if (status === "converted" && lead.status === "converted")
    redirect("/dashboard/leads?done=" + encodeURIComponent("Lead is already converted — nothing changed."));
  let result = await supabase.from("leads")
    .update({
      status,
      ...(lead.first_response_at
        ? {} : { first_response_at: new Date().toISOString() }),
    })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  if (result.error && /first_response_at|column|schema cache|PGRST204/i.test(result.error.message))
    result = await supabase.from("leads").update({ status })
      .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not update the lead status");
  if (failure) throw new Error(`${failure} Nothing was changed.`);
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads?done=" + encodeURIComponent("Lead status updated."));
}

/* Phase 14: feedback / NPS */
export async function submitFeedback(formData: FormData) {
  const org = await ctx();
  const scoreRaw = Number(formData.get("score"));
  const score = Number.isFinite(scoreRaw) ? Math.min(10, Math.max(0, Math.trunc(scoreRaw))) : null;
  const message = cleanText(formData.get("message"), 1000) || null;
  if (score === null && !message) throw new Error("Add a score or a message.");
  const supabase = await createClient();
  const { error } = await supabase.from("feedback").insert({
    org_id: org.orgId, profile_id: org.userId, score, message,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard");
  redirect("/dashboard?feedback=thanks");
}

/* Phase 14: industry templates — one click seeds existing modules */
const TEMPLATES: Record<string, {
  canned: { title: string; body: string }[];
  sequence: { name: string; steps: { subject: string; body: string; delay_days: number }[] };
}> = {
  salon: {
    canned: [
      { title: "Appointment reminder", body: "Hi {{name}}, reminder for your appointment tomorrow. Reply YES to confirm." },
      { title: "Price list", body: "Hi! Sharing our latest price list. Haircut, colour and bridal packages available." },
    ],
    sequence: {
      name: "Salon win-back",
      steps: [
        { subject: "We miss you at the salon", body: "Hi {{name}}, it has been a while. Book this week and get a free head massage.", delay_days: 0 },
        { subject: "Festive offers inside", body: "Hi {{name}}, festive packages are live. Reply to book your slot.", delay_days: 5 },
      ],
    },
  },
  clinic: {
    canned: [
      { title: "Report ready", body: "Hello, your report is ready. Please visit the clinic or reply for a copy." },
      { title: "Follow-up due", body: "Hello, your follow-up visit is due this week. Please book a time." },
    ],
    sequence: {
      name: "Clinic follow-up",
      steps: [
        { subject: "How are you feeling?", body: "Hello {{name}}, checking in after your visit. Reply if you need anything.", delay_days: 2 },
        { subject: "Time for your review", body: "Hello {{name}}, your review is due. Book a slot that suits you.", delay_days: 14 },
      ],
    },
  },
  agency: {
    canned: [
      { title: "Proposal sent", body: "Hi {{name}}, proposal shared. Happy to walk you through it on a call." },
      { title: "Kickoff next steps", body: "Welcome aboard! Next: kickoff call, asset sharing, and timeline confirmation." },
    ],
    sequence: {
      name: "Agency nurture",
      steps: [
        { subject: "Ideas for {{company}}", body: "Hi {{name}}, three quick growth ideas for {{company}} inside.", delay_days: 0 },
        { subject: "Case study: 2x leads", body: "Hi {{name}}, how a similar business doubled enquiries in 60 days.", delay_days: 4 },
        { subject: "15-min audit?", body: "Hi {{name}}, open to a free 15-minute audit this week?", delay_days: 9 },
      ],
    },
  },
  trader: {
    canned: [
      { title: "Payment reminder", body: "Namaste, gentle reminder for the pending payment. Please share UTR after transfer." },
      { title: "Dispatch update", body: "Your order has been dispatched. Tracking details shared shortly." },
    ],
    sequence: {
      name: "Trader re-order",
      steps: [
        { subject: "Re-order reminder", body: "Namaste {{name}}, stock running low? Re-order in one reply.", delay_days: 0 },
        { subject: "New arrivals", body: "Namaste {{name}}, new stock arrived. Best rates for regular buyers.", delay_days: 7 },
      ],
    },
  },
};

export async function applyTemplate(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can apply templates.");
  const key = cleanText(formData.get("template"), 30);
  const template = TEMPLATES[key];
  if (!template) throw new Error("Unknown template.");
  const supabase = await createClient();
  const { data: existing } = await supabase.from("sequences").select("id")
    .eq("org_id", org.orgId).eq("name", template.sequence.name).limit(1).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing) {
    redirect("/dashboard/templates?done=" + encodeURIComponent(
      `${key} pack was already applied to this workspace — find its replies in Desk and its sequence in Cadences. Nothing duplicated.`));
  }
  // Each write is checked and rolled back on failure: a half-applied
  // pack must neither show green nor block a retry as "already applied".
  const { data: canned, error: cannedError } = await supabase.from("canned_replies").insert(
    template.canned.map((c) => ({ org_id: org.orgId, title: c.title, body: c.body })))
    .select("id");
  if (cannedError || !canned?.length) {
    redirect("/dashboard/templates?error=" + encodeURIComponent(
      `Could not apply the ${key} pack: ${cannedError?.message ?? "canned replies were not saved"}. Nothing was applied — run the pending migrations (one-paste file), then try again.`));
  }
  const rollbackCanned = async () => {
    const { data: removed, error } = await supabase.from("canned_replies").delete()
      .in("id", canned.map((c) => c.id)).eq("org_id", org.orgId).select("id");
    return !error && (removed?.length ?? 0) === canned.length;
  };
  const { data: seq, error: seqError } = await supabase.from("sequences")
    .insert({ org_id: org.orgId, name: template.sequence.name })
    .select("id").maybeSingle();
  if (seqError || !seq) {
    const clean = await rollbackCanned();
    redirect("/dashboard/templates?error=" + encodeURIComponent(
      `Could not apply the ${key} pack: ${seqError?.message ?? "sequence was not saved"}.` +
      (clean ? " Nothing was left behind; you can safely retry."
             : " Warning: the canned replies could not be removed — delete them in Desk before retrying.")));
  }
  const { error: stepsError } = await supabase.from("sequence_steps").insert(
    template.sequence.steps.map((s, i) => ({
      sequence_id: seq.id, position: i + 1,
      subject: s.subject, body: s.body, delay_days: s.delay_days,
    })));
  if (stepsError) {
    const { data: removedSeq, error: seqDeleteError } = await supabase.from("sequences")
      .delete().eq("id", seq.id).eq("org_id", org.orgId).select("id");
    const clean = !seqDeleteError && !!removedSeq?.length && await rollbackCanned();
    redirect("/dashboard/templates?error=" + encodeURIComponent(
      `Could not apply the ${key} pack: its sequence steps were not saved (${stepsError.message}).` +
      (clean ? " Nothing was left behind; you can safely retry."
             : " Warning: part of the pack could not be removed — check Desk replies and Cadences before retrying, or it may duplicate.")));
  }
  revalidatePath("/dashboard/templates");
  redirect("/dashboard/templates?done=" + encodeURIComponent(
    `${key} pack applied ✓ ${template.canned.length} canned replies added to Desk, "${template.sequence.name}" sequence (${template.sequence.steps.length} emails) added to Cadences.`));
}

/* Phase 15: retention — archive stale unqualified leads + closed cases */
export async function archiveOldRecords(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can archive records.");
  const days = Math.min(3650, Math.max(30, Math.trunc(Number(formData.get("days"))) || 365));
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const supabase = await createClient();
  const { data: leads, error: leadsError } = await supabase.from("leads")
    .update({ archived_at: new Date().toISOString() })
    .eq("org_id", org.orgId).eq("status", "unqualified")
    .lt("created_at", cutoff).is("archived_at", null)
    .select("id");
  const { data: cases, error: casesError } = await supabase.from("cases")
    .update({ archived_at: new Date().toISOString() })
    .eq("org_id", org.orgId).eq("status", "closed")
    .lt("created_at", cutoff).is("archived_at", null)
    .select("id");
  if (leadsError || casesError) {
    redirect("/dashboard/settings?error=" + encodeURIComponent(
      `Archive partly failed: ${(leadsError ?? casesError)?.message}. ` +
      `${leads?.length ?? 0} lead(s) and ${cases?.length ?? 0} ticket(s) were archived before the failure.`));
  }
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent(
    `Archived ${leads?.length ?? 0} old unqualified leads and ${cases?.length ?? 0} closed tickets. Export before deleting anything permanently.`));
}
