import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { sendEmail, emailShell, isEmailConfigured, type SenderIdentity } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { escapeHtml } from "@/lib/security";
import { unsubscribeUrl } from "@/lib/unsubscribe";
import { isDoNotContact } from "@/lib/do-not-contact";
import { inr, istToday } from "@/lib/utils";
import { sendWhatsApp, normalizePhone } from "@/lib/whatsapp";

/**
 * Daily engine (Vercel Cron, see vercel.json):
 *  1. sends due email-sequence steps (suppression-checked, with a
 *     signed unsubscribe link in every mail),
 *  2. emails invoice reminders for invoices due within 3 days or
 *     overdue (at most one reminder per invoice per week),
 *  3. notifies workspace owners/admins about SLA-breached Desk
 *     tickets,
 *  4. downgrades workspaces whose paid period has ended to Free.
 * Protected by CRON_SECRET when set (Vercel sends it as a Bearer
 * token automatically). Bounded work per run; safe to run twice.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }
  const svc = await createServiceClient();
  const now = new Date();
  /* Sender identity per org (business From name + owner Reply-To),
     cached for the run so customer-facing cron mail never shows the
     raw workspace name. Platform mail to owners (dunning, weekly
     report, onboarding) deliberately stays YourBizz-branded. */
  const identityCache = new Map<string, Awaited<ReturnType<typeof loadSenderIdentity>>>();
  async function identityFor(orgId: string) {
    let identity = identityCache.get(orgId);
    if (!identity) {
      identity = await loadSenderIdentity(svc, orgId);
      identityCache.set(orgId, identity);
    }
    return identity;
  }
  await svc.from("status_checks").insert({ ok: true })
    .then(() => undefined, () => undefined);

  /* Send-once guard: cron may run every few minutes (cron-job.org), so
     date-based emails must never repeat. email_logs is the sent-marker. */
  async function sendOnce(input: {
    orgId: string; to: string; subject: string; html: string;
    sender?: SenderIdentity;
    relatedType: string; relatedId?: string; windowDays: number;
    /* Set false when the subject embeds changing numbers (weekly report):
       dedupe on related_type alone, or a changed count looks like a new mail. */
    matchSubject?: boolean;
  }): Promise<boolean> {
    const since = new Date(now.getTime() - input.windowDays * 86400000).toISOString();
    let query = svc.from("email_logs").select("id")
      .eq("org_id", input.orgId).eq("to_email", input.to)
      .eq("related_type", input.relatedType)
      .gte("created_at", since);
    /* A specific record (invoice/quote) is the identity when we have one;
       otherwise the subject is, unless the caller opts out above. */
    if (input.relatedId) query = query.eq("related_id", input.relatedId);
    else if (input.matchSubject !== false) query = query.eq("subject", input.subject);
    const { data: prior } = await query
      .in("status", ["sent", "queued"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (prior) return false;
    /* Claim before sending: the queued row is the marker, so overlapping
       cron runs cannot both send, and if the marker cannot be written we
       fail closed (skip this run, retry next) instead of risking repeats
       every few minutes. A crashed run leaves a queued row that blocks
       only until it falls out of the window above. */
    const { data: claim, error: claimError } = await svc.from("email_logs").insert({
      org_id: input.orgId, to_email: input.to, subject: input.subject,
      status: "queued", related_type: input.relatedType,
      related_id: input.relatedId ?? null,
    }).select("id").maybeSingle().then((r) => r, () => ({ data: null, error: true }));
    if (claimError || !claim) return false;
    const res = await sendEmail({ to: input.to, subject: input.subject, html: input.html, sender: input.sender });
    await svc.from("email_logs")
      .update({ status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null })
      .eq("id", claim.id).then(() => undefined, () => undefined);
    return res.ok;
  }

  const summary = { sequenceEmails: 0, invoiceReminders: 0, slaAlerts: 0, downgraded: 0, recurringInvoices: 0, dunning: 0, trialReminders: 0, weeklyReports: 0, greetings: 0, duplicateAlerts: 0, quoteReminders: 0, onboardingEmails: 0, reviewRequests: 0, scheduledSent: 0, recurringExpenses: 0, outboxDone: 0, outboxDead: 0, taskOverdue: 0, invoiceOverdue: 0, leaveRequested: 0 };

  /* 0a) Cross-app event outbox: retry/dead-letter sweep (Phase 4).
     Inline delivery handles the happy path; this bounded sweep is
     what makes retries and dead-lettering real. Pre-migration the
     table is absent and this is a no-op. */
  {
    const { processOutbox } = await import("@/lib/integration/events");
    const swept = await processOutbox(svc, { limit: 100 })
      .catch(() => ({ processed: 0, done: 0, failed: 0, dead: 0 }));
    summary.outboxDone = swept.done;
    summary.outboxDead = swept.dead;
  }

  /* 0) Delayed workflow steps that are due. Each run is claimed
     atomically (pending -> processing, migration 20261222100000)
     before executing, so overlapping cron runs cannot double-send;
     a 'processing' run stranded by a crash for >10 minutes is
     reclaimed. Pre-migration the claim falls back to an atomic
     pending -> done flip (still no double-execute). */
  {
    const staleBefore = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
    let { data: delayed } = await svc.from("workflow_delayed_runs")
      .select("*")
      .or(`and(status.eq.pending,run_at.lte.${now.toISOString()}),` +
          `and(status.eq.processing,claimed_at.lt.${staleBefore})`)
      .limit(100)
      .then((r) => r, () => ({ data: null }));
    if (!delayed) {
      // Pre-migration: no claimed_at column yet.
      ({ data: delayed } = await svc.from("workflow_delayed_runs")
        .select("*").eq("status", "pending")
        .lte("run_at", now.toISOString()).limit(100)
        .then((r) => r, () => ({ data: null })));
    }
    if (delayed?.length) {
      const { runWorkflowActions } = await import("@/lib/workflows");
      for (const run of delayed) {
        // Fresh claim stamp per run (like the outbox sweep): it is
        // this holder's token, and the finish below must match it.
        const claimStamp = new Date().toISOString();
        let claimQuery = svc.from("workflow_delayed_runs")
          .update({ status: "processing", claimed_at: claimStamp })
          .eq("id", run.id).eq("status", run.status);
        // Match the exact prior claim stamp (or its absence) so two
        // reclaimers of a stale/unstamped row cannot both win.
        claimQuery = run.claimed_at
          ? claimQuery.eq("claimed_at", run.claimed_at)
          : claimQuery.is("claimed_at", null);
        const { data: claimed, error: claimError } = await claimQuery
          .select("id").maybeSingle()
          .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
        if (!claimed && !claimError) continue; // another cron won it
        let fallbackClaim = false;
        if (!claimed && claimError) {
          // Pre-migration fallback claim: atomic pending -> done.
          const { data: fallback } = await svc.from("workflow_delayed_runs")
            .update({ status: "done" })
            .eq("id", run.id).eq("status", "pending")
            .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
          if (!fallback) continue;
          fallbackClaim = true;
        }
        let results: string[];
        try {
          results = await runWorkflowActions(
            svc, run.org_id,
            (Array.isArray(run.actions) ? run.actions : []) as { type: string }[],
            (run.record ?? {}) as Record<string, unknown>,
            { workflowId: run.workflow_id });
        } catch (e) {
          results = [`failed: ${e instanceof Error ? e.message : "workflow actions failed"}`];
        }
        // Guarded finish (outbox pattern): only the holder of THIS
        // claim writes the outcome. If execution ran past the stale
        // window and another cron reclaimed the row, this late write
        // must not regress its status or double-log the run.
        let finishQuery = svc.from("workflow_delayed_runs")
          .update({ status: results.some((r) => r.startsWith("failed")) ? "failed" : "done" })
          .eq("id", run.id);
        finishQuery = fallbackClaim
          ? finishQuery.eq("status", "done")
          : finishQuery.eq("status", "processing").eq("claimed_at", claimStamp);
        const { data: finished } = await finishQuery
          .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
        if (!finished) continue; // reclaimed — the new holder owns it
        await svc.from("workflow_runs").insert({
          workflow_id: run.workflow_id,
          status: results.some((r) => r.startsWith("failed")) ? "failed" : "done",
          detail: { delayed: true, results },
        }).then(() => undefined, () => undefined);
      }
    }
  }

  /* 1) Cadences: email steps auto-send; call/WhatsApp/task steps create tasks */
  {
    const { data: due } = await svc
      .from("sequence_enrollments")
      .select("*, sequences(name, status, org_id)")
      .eq("status", "active")
      .lte("next_send_at", now.toISOString())
      .limit(200);
    for (const enrollment of due ?? []) {
      const sequence = enrollment.sequences as unknown as
        { name: string; status: string; org_id: string } | null;
      if (!sequence || sequence.status !== "active") continue;

      const { data: suppressed } = await svc
        .from("email_suppressions")
        .select("id")
        .eq("org_id", enrollment.org_id)
        .eq("email", enrollment.email)
        .maybeSingle();
      if (suppressed || await isDoNotContact(svc as never, enrollment.org_id, { email: enrollment.email })) {
        await svc.from("sequence_enrollments")
          .update({ status: "unsubscribed" }).eq("id", enrollment.id);
        continue;
      }

      const { data: steps } = await svc
        .from("sequence_steps")
        .select("*")
        .eq("sequence_id", enrollment.sequence_id)
        .order("position");
      const step = (steps ?? [])[enrollment.current_step];
      if (!step) {
        await svc.from("sequence_enrollments")
          .update({ status: "completed" }).eq("id", enrollment.id);
        continue;
      }

      const stepKind = (step as { step_kind?: string }).step_kind ?? "email";
      if (stepKind !== "email") {
        const { data: owner } = await svc.from("organization_members")
          .select("profile_id").eq("org_id", enrollment.org_id)
          .eq("role", "owner").maybeSingle();
        await svc.from("tasks").insert({
          org_id: enrollment.org_id,
          owner_id: owner?.profile_id ?? null,
          title: `${stepKind === "call" ? "📞 Call" : stepKind === "whatsapp" ? "💬 WhatsApp" : "✅"} ${enrollment.name ?? enrollment.email}: ${step.subject}`,
          description: step.body,
          due_at: now.toISOString(),
          priority: "high",
          related_type: enrollment.lead_id ? "lead" : enrollment.contact_id ? "contact" : null,
          related_id: enrollment.lead_id ?? enrollment.contact_id ?? null,
        }).then(() => undefined, () => undefined);
        summary.sequenceEmails++;
        const nextTask = (steps ?? [])[enrollment.current_step + 1];
        await svc.from("sequence_enrollments").update(
          nextTask
            ? { current_step: enrollment.current_step + 1,
                next_send_at: new Date(now.getTime() + nextTask.delay_days * 86400000).toISOString() }
            : { current_step: enrollment.current_step + 1, status: "completed" }
        ).eq("id", enrollment.id);
        continue;
      }
      if (!isEmailConfigured()) continue;
      const sender = await identityFor(enrollment.org_id);
      const fill = (text: string) =>
        text
          .replaceAll("{{name}}", enrollment.name ?? "there")
          .replaceAll("{{company}}", sender.businessName);
      const subject = fill(step.subject);
      const bodyHtml =
        escapeHtml(fill(step.body)).replace(/\n/g, "<br/>") +
        `<p style="margin-top:24px;font-size:12px;color:#94a3b8">` +
        `<a href="${escapeHtml(unsubscribeUrl(enrollment.org_id, enrollment.email))}">Unsubscribe</a></p>`;
      const res = await sendEmail({
        to: enrollment.email,
        subject,
        html: emailShell(subject, bodyHtml, sender),
        sender,
      });
      await svc.from("email_logs").insert({
        org_id: enrollment.org_id, to_email: enrollment.email, subject,
        status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
        related_type: "sequence", related_id: enrollment.sequence_id,
      });
      if (res.ok) summary.sequenceEmails++;

      const next = (steps ?? [])[enrollment.current_step + 1];
      await svc.from("sequence_enrollments").update(
        next
          ? {
              current_step: enrollment.current_step + 1,
              next_send_at: new Date(
                now.getTime() + next.delay_days * 86400000
              ).toISOString(),
            }
          : { current_step: enrollment.current_step + 1, status: "completed" }
      ).eq("id", enrollment.id);
    }

    /* 2) Invoice reminders (smart timing: never on Sundays) */
    const in3Days = new Date(now.getTime() + 3 * 86400000).toISOString().slice(0, 10);
    const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
    const { data: invoices } = await svc
      .from("invoices")
      .select("*")
      .in("status", ["sent", "overdue", "partially_paid"])
      .not("customer_email", "is", null)
      .not("due_date", "is", null)
      .lte("due_date", in3Days)
      .limit(100);
    for (const invoice of invoices ?? []) {
      if (now.getUTCDay() === 0) break; // Sunday: let customers rest
      if (invoice.reminder_sent_at && invoice.reminder_sent_at > weekAgo) continue;
      const sender = await identityFor(invoice.org_id);
      const due = invoice.total_paise - (invoice.amount_paid_paise ?? 0);
      if (due <= 0) continue;
      const subject = `Reminder: invoice ${invoice.number} from ${sender.businessName} — ${inr(due)} due`;
      const body =
        `<p>Hello ${escapeHtml(invoice.customer_name)},</p>` +
        `<p>A friendly reminder that invoice <b>${escapeHtml(invoice.number)}</b> ` +
        `for <b>${inr(due)}</b> is due by ${escapeHtml(invoice.due_date)}.</p>` +
        (invoice.payment_link_url
          ? `<p><a href="${escapeHtml(invoice.payment_link_url)}" style="display:inline-block;background:#176b3a;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Pay ${inr(due)} securely</a></p>`
          : "") +
        `<p>Thank you for your business.</p>`;
      const sent = await sendOnce({
        orgId: invoice.org_id, to: invoice.customer_email, subject, sender,
        html: emailShell(subject, body, sender), relatedType: "invoice_reminder",
        relatedId: invoice.id, windowDays: 7,
      });
      if (sent) {
        summary.invoiceReminders++;
        await svc.from("invoices")
          .update({ reminder_sent_at: now.toISOString() })
          .eq("id", invoice.id).then(() => undefined, () => undefined);
      }
    }
  }

  /* 2b) Recurring invoices due today */
  const today = now.toISOString().slice(0, 10);
  const { data: recurring } = await svc
    .from("recurring_invoices")
    .select("*")
    .eq("active", true)
    .lte("next_run", today)
    .limit(100);
  for (const r of recurring ?? []) {
    const { count } = await svc.from("invoices")
      .select("id", { count: "exact", head: true }).eq("org_id", r.org_id);
    const tax = Math.round((r.subtotal_paise * Number(r.tax_percent)) / 100);
    const { error } = await svc.from("invoices").insert({
      org_id: r.org_id,
      number: `INV-${String((count ?? 0) + 1).padStart(4, "0")}`,
      customer_name: r.customer_name,
      customer_email: r.customer_email,
      status: "sent",
      subtotal_paise: r.subtotal_paise,
      tax_percent: r.tax_percent,
      tax_paise: tax,
      total_paise: r.subtotal_paise + tax,
      due_date: new Date(now.getTime() + 14 * 86400000).toISOString().slice(0, 10),
    });
    if (!error) {
      summary.recurringInvoices++;
      const next = new Date(r.next_run);
      if (r.frequency === "monthly") next.setMonth(next.getMonth() + 1);
      else if (r.frequency === "quarterly") next.setMonth(next.getMonth() + 3);
      else next.setFullYear(next.getFullYear() + 1);
      await svc.from("recurring_invoices")
        .update({ next_run: next.toISOString().slice(0, 10) })
        .eq("id", r.id);
    }
  }

  /* 2c) Recurring expenses due this month (IST calendar) */
  try {
    const ist = istToday(now);
    const [iy, im, iday] = ist.split("-").map(Number);
    const { data: recExp } = await svc.from("recurring_expenses")
      .select("*").eq("active", true).lte("day_of_month", iday).limit(200)
      .then((r) => r, () => ({ data: null }));
    for (const r of recExp ?? []) {
      const spentOn = `${iy}-${String(im).padStart(2, "0")}-${String(r.day_of_month).padStart(2, "0")}`;
      // Dedupe: an expense already booked for the scheduled date (by an
      // earlier cron run) means this month is done for this template.
      const { data: existing } = await svc.from("expenses").select("id")
        .eq("org_id", r.org_id).eq("description", r.description)
        .eq("amount_paise", r.amount_paise).eq("spent_on", spentOn)
        .limit(1).maybeSingle().then((x) => x, () => ({ data: null }));
      if (existing) continue;
      const category = ["rent", "salary", "marketing", "software", "travel",
        "utilities", "inventory", "tax", "other"].includes(r.category)
        ? r.category : "other";
      const { error } = await svc.from("expenses").insert({
        org_id: r.org_id, category, description: r.description,
        amount_paise: r.amount_paise, spent_on: spentOn,
      });
      if (!error) summary.recurringExpenses++;
    }
  } catch { /* recurring_expenses needs the groups migration */ }

  /* 3) SLA-breached Desk tickets -> notify owners/admins */
  const { data: breached } = await svc
    .from("cases")
    .select("id, org_id, subject")
    .in("status", ["open", "in_progress", "waiting"])
    .not("sla_due_at", "is", null)
    .lt("sla_due_at", now.toISOString())
    .limit(100);
  const byOrg = new Map<string, number>();
  for (const c of breached ?? []) {
    byOrg.set(c.org_id, (byOrg.get(c.org_id) ?? 0) + 1);
    // Escalation: breached tickets jump to urgent priority.
    await svc.from("cases").update({ priority: "urgent" })
      .eq("id", c.id).neq("priority", "urgent")
      .then(() => undefined, () => undefined);
  }
  for (const [orgId, count] of byOrg) {
    const { data: admins } = await svc
      .from("organization_members")
      .select("profile_id")
      .eq("org_id", orgId)
      .in("role", ["owner", "admin"]);
    const todayStart = new Date(now.toISOString().slice(0, 10)).toISOString();
    for (const admin of admins ?? []) {
      const { data: already } = await svc
        .from("notifications")
        .select("id")
        .eq("org_id", orgId)
        .eq("profile_id", admin.profile_id)
        .eq("title", "Desk SLA breached")
        .gte("created_at", todayStart)
        .maybeSingle();
      if (already) continue;
      await svc.from("notifications").insert({
        org_id: orgId,
        profile_id: admin.profile_id,
        title: "Desk SLA breached",
        body: `${count} ticket${count === 1 ? "" : "s"} past SLA due time need attention.`,
        link: "/dashboard/cases",
      });
      summary.slaAlerts++;
    }
  }

  /* 3b) Dunning: past-due subscriptions get a polite weekly nudge */
  const { data: pastDue } = await svc
    .from("subscriptions")
    .select("org_id, plan, dunning_last_at")
    .eq("status", "past_due")
    .limit(100);
  for (const sub of pastDue ?? []) {
    const last = sub.dunning_last_at ? new Date(sub.dunning_last_at).getTime() : 0;
    if (now.getTime() - last < 3 * 86400000) continue;
    const { data: owners } = await svc
      .from("organization_members")
      .select("profile_id, profiles(email)")
      .eq("org_id", sub.org_id)
      .in("role", ["owner", "admin"]);
    for (const owner of owners ?? []) {
      const { data: dup } = await svc.from("notifications").select("id")
        .eq("org_id", sub.org_id).eq("profile_id", owner.profile_id)
        .eq("title", "Payment needs attention")
        .gte("created_at", new Date(now.getTime() - 3 * 86400000).toISOString())
        .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
      if (!dup) {
        await svc.from("notifications").insert({
          org_id: sub.org_id,
          profile_id: owner.profile_id,
          title: "Payment needs attention",
          body: `Your ${sub.plan} plan payment did not go through. Update billing to keep your workspace running smoothly.`,
          link: "/dashboard/billing",
        }).then(() => undefined, () => undefined);
      }
      const email = (owner.profiles as unknown as { email?: string } | null)?.email;
      if (email && isEmailConfigured()) {
        await sendOnce({
          orgId: sub.org_id, to: email,
          subject: "YourBizz payment needs attention",
          html: emailShell(
            "Payment needs attention",
            `<p>Your <b>${escapeHtml(sub.plan)}</b> plan payment did not go through.</p><p>Please update your billing details to avoid interruption. Your data stays safe either way.</p>`
          ),
          relatedType: "dunning", windowDays: 3,
        });
      }
    }
    await svc.from("subscriptions")
      .update({ dunning_last_at: now.toISOString() })
      .eq("org_id", sub.org_id);
    summary.dunning++;
  }

  /* 3c) Trial reminders: day 11-13 of the 14-day Growth trial */
  const { data: trialing } = await svc
    .from("organizations")
    .select("id, name, trial_ends_at, plan")
    .eq("plan", "free")
    .gt("trial_ends_at", now.toISOString())
    .lt("trial_ends_at", new Date(now.getTime() + 3 * 86400000).toISOString())
    .limit(100);
  for (const orgRow of trialing ?? []) {
    const { data: owners } = await svc
      .from("organization_members")
      .select("profile_id")
      .eq("org_id", orgRow.id)
      .eq("role", "owner");
    for (const owner of owners ?? []) {
      const todayStart = new Date(now.toISOString().slice(0, 10)).toISOString();
      const { data: already } = await svc.from("notifications")
        .select("id").eq("org_id", orgRow.id).eq("profile_id", owner.profile_id)
        .eq("title", "Your Growth trial ends soon").gte("created_at", todayStart)
        .maybeSingle();
      if (already) continue;
      await svc.from("notifications").insert({
        org_id: orgRow.id,
        profile_id: owner.profile_id,
        title: "Your Growth trial ends soon",
        body: "Keep every app and limit by choosing a plan — annual billing gives 12 months for the price of 10.",
        link: "/dashboard/billing",
      });
      summary.trialReminders++;
    }
  }

  /* 4) Downgrade expired paid plans. Each downgrade re-checks expiry
     under row locks (RPC), so a renewal webhook landing between the
     read and the write can never be overwritten back to Free; batches
     loop so a backlog over 100 does not keep paid limits for days. */
  for (let batch = 0; batch < 20; batch++) {
    const { data: expired, error: expiredError } = await svc
      .from("subscriptions")
      .select("org_id, plan, current_period_end")
      .neq("plan", "free")
      .not("current_period_end", "is", null)
      .lt("current_period_end", now.toISOString())
      .limit(100);
    if (expiredError) {
      console.error("Cron expired-plan read failed:", expiredError.message);
      break;
    }
    if (!expired?.length) break;
    let progressed = false;
    for (const sub of expired) {
      const { data: downgraded, error: rpcError } = await svc.rpc(
        "downgrade_expired_subscription",
        { p_org_id: sub.org_id }
      );
      if (!rpcError) {
        if (downgraded === true) {
          summary.downgraded++;
          progressed = true;
        }
        continue;
      }
      const missingRpc =
        rpcError.code === "PGRST202" ||
        rpcError.code === "42883" ||
        /could not find the function|function .* does not exist/i.test(rpcError.message);
      if (!missingRpc) {
        console.error("Cron downgrade failed:", rpcError.message);
        continue;
      }
      // Pre-migration fallback: conditional subscription update first
      // (only if still expired at write time), org second.
      const { data: updated, error: subUpdateError } = await svc
        .from("subscriptions")
        .update({ plan: "free", status: "cancelled", cancel_at_period_end: true })
        .eq("org_id", sub.org_id)
        .eq("plan", sub.plan)
        .lt("current_period_end", now.toISOString())
        .select("org_id");
      if (subUpdateError) {
        console.error("Cron downgrade failed:", subUpdateError.message);
        continue;
      }
      if (!updated?.length) continue; // renewed in the meantime
      progressed = true;
      const { error: orgUpdateError } = await svc
        .from("organizations")
        .update({ plan: "free" })
        .eq("id", sub.org_id)
        .eq("plan", sub.plan);
      if (orgUpdateError) {
        console.error("Cron downgrade org update failed:", orgUpdateError.message);
        continue;
      }
      summary.downgraded++;
    }
    if (!progressed || expired.length < 100) break;
  }

  /* 5) Weekly owner report (Mondays UTC): last 7 days in one email */
  if (now.getUTCDay() === 1 && isEmailConfigured()) {
    const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
    const { data: orgs } = await svc.from("organizations")
      .select("id, name").limit(200);
    for (const orgRow of orgs ?? []) {
      try {
        const [{ count: newLeads }, { count: newDeals }, { data: paid }] =
          await Promise.all([
            svc.from("leads").select("id", { count: "exact", head: true })
              .eq("org_id", orgRow.id).gte("created_at", weekAgo),
            svc.from("deals").select("id", { count: "exact", head: true })
              .eq("org_id", orgRow.id).gte("created_at", weekAgo),
            svc.from("invoices").select("total_paise")
              .eq("org_id", orgRow.id).eq("status", "paid")
              .gte("paid_at", weekAgo).limit(500),
          ]);
        const collected = (paid ?? []).reduce((sum, i) => sum + i.total_paise, 0);
        const { data: owners } = await svc.from("organization_members")
          .select("profile_id").eq("org_id", orgRow.id).eq("role", "owner").limit(5);
        for (const owner of owners ?? []) {
          const { data: profile } = await svc.from("profiles")
            .select("email").eq("id", owner.profile_id).maybeSingle();
          if (!profile?.email) continue;
          const subject = `${orgRow.name} weekly report — ${newLeads ?? 0} leads, ${inr(collected)} collected`;
          const body = `
            <p>Your week at <b>${escapeHtml(orgRow.name)}</b>:</p>
            <ul>
              <li>New leads: <b>${newLeads ?? 0}</b></li>
              <li>New deals: <b>${newDeals ?? 0}</b></li>
              <li>Collected (paid invoices): <b>${inr(collected)}</b></li>
            </ul>
            <p>Open Analytics in YourBizz for the full picture.</p>
            <p><b>Weekly backup:</b> download your full workspace export anytime from
            Settings → Export everything. Your data is never locked in.</p>`;
          if (await sendOnce({ orgId: orgRow.id, to: profile.email, subject, html: emailShell(subject, body), relatedType: "weekly_report", windowDays: 6, matchSubject: false })) summary.weeklyReports++;
        }
      } catch { /* one workspace never blocks the rest */ }
    }
  }

  /* 6) Birthday / anniversary greetings due today */
  try {
    const mmdd = now.toISOString().slice(5, 10);
    const { data: contacts } = await svc.from("contacts")
      .select("org_id, first_name, last_name, birthday, anniversary")
      .limit(1000);
    for (const c of contacts ?? []) {
      const isBirthday = c.birthday && String(c.birthday).slice(5, 10) === mmdd;
      const isAnniversary = c.anniversary && String(c.anniversary).slice(5, 10) === mmdd;
      if (!isBirthday && !isAnniversary) continue;
      const { data: owners } = await svc.from("organization_members")
        .select("profile_id").eq("org_id", c.org_id).eq("role", "owner").limit(3);
      for (const owner of owners ?? []) {
        const title = isBirthday ? "Customer birthday today" : "Customer anniversary today";
        const body = `Wish ${c.first_name} ${c.last_name} — a small greeting builds big loyalty.`;
        const { data: dup } = await svc.from("notifications").select("id")
          .eq("org_id", c.org_id).eq("profile_id", owner.profile_id)
          .eq("title", title).eq("body", body)
          .gte("created_at", new Date(now.getTime() - 20 * 3600000).toISOString())
          .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
        if (dup) continue;
        await svc.from("notifications").insert({
          org_id: c.org_id, profile_id: owner.profile_id, title, body,
          link: "/dashboard/contacts",
        }).then(() => undefined, () => undefined);
        summary.greetings++;
      }
    }
  } catch { /* greetings need migration 9 columns */ }

  /* 7) Weekly duplicate scan (Mondays): same email across leads+contacts */
  if (now.getUTCDay() === 1) {
    try {
      const [{ data: leadRows }, { data: contactRows }] = await Promise.all([
        svc.from("leads").select("org_id, email").not("email", "is", null).limit(2000),
        svc.from("contacts").select("org_id, email").not("email", "is", null).limit(2000),
      ]);
      const seen = new Map<string, number>();
      for (const r of [...(leadRows ?? []), ...(contactRows ?? [])]) {
        const key = `${r.org_id}:${String(r.email).toLowerCase()}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      const dupByOrg = new Map<string, number>();
      for (const [key, count] of seen) {
        if (count > 1) {
          const orgId = key.split(":")[0];
          dupByOrg.set(orgId, (dupByOrg.get(orgId) ?? 0) + 1);
        }
      }
      for (const [orgId, count] of dupByOrg) {
        const { data: owners } = await svc.from("organization_members")
          .select("profile_id").eq("org_id", orgId).eq("role", "owner").limit(3);
        for (const owner of owners ?? []) {
          const { data: dup } = await svc.from("notifications").select("id")
            .eq("org_id", orgId).eq("profile_id", owner.profile_id)
            .eq("title", "Possible duplicates found")
            .gte("created_at", new Date(now.getTime() - 6 * 86400000).toISOString())
            .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
          if (dup) continue;
          await svc.from("notifications").insert({
            org_id: orgId, profile_id: owner.profile_id,
            title: "Possible duplicates found",
            body: `${count} email address${count === 1 ? "" : "es"} appear more than once across leads and contacts. Use merge on the Leads page.`,
            link: "/dashboard/leads",
          }).then(() => undefined, () => undefined);
          summary.duplicateAlerts++;
        }
      }
    } catch { /* scan is best-effort */ }
  }

  /* 8) Quote expiry reminders (2 days before valid_until) */
  if (isEmailConfigured()) {
    try {
      const in2Days = new Date(now.getTime() + 2 * 86400000).toISOString().slice(0, 10);
      const { data: expiring } = await svc.from("quotes")
        .select("id, org_id, customer_name, customer_email, total_paise, valid_until")
        .eq("status", "sent").eq("valid_until", in2Days)
        .not("customer_email", "is", null).limit(50);
      for (const quote of expiring ?? []) {
        const sender = await identityFor(quote.org_id);
        const subject = `Your quote from ${sender.businessName} expires in 2 days`;
        const body = `
          <p>Hello ${escapeHtml(quote.customer_name ?? "there")},</p>
          <p>Your quote of <b>${inr(quote.total_paise ?? 0)}</b> is valid until
          <b>${escapeHtml(quote.valid_until)}</b>. Accept it before then to lock this price.</p>`;
        if (await sendOnce({ orgId: quote.org_id, to: quote.customer_email, subject, sender, html: emailShell(subject, body, sender), relatedType: "quote_reminder", relatedId: quote.id, windowDays: 7 })) summary.quoteReminders++;
      }
    } catch { /* quote columns need migration 8 */ }
  }

  /* 9) Onboarding drip: day 1 / 3 / 7 tips to workspace owners */
  if (isEmailConfigured()) {
    try {
      const tips: Record<number, { subject: string; body: string }> = {
        1: {
          subject: "Day 1: get your first lead into YourBizz",
          body: "<p>Create a form in <b>Forms</b>, share its link or QR code, and watch leads arrive scored and ready. Or import your existing list from <b>Import / Export</b>.</p>",
        },
        3: {
          subject: "Day 3: send your first GST invoice",
          body: "<p>Open <b>Books</b>, create an invoice with GST, then use <b>Email + pay link</b> so customers pay by UPI in one tap.</p>",
        },
        7: {
          subject: "Day 7: automate the follow-ups",
          body: "<p>Install a preset in <b>Automation</b> (welcome leads, ticket acknowledgement, payment thanks) and let YourBizz do the chasing.</p>",
        },
      };
      const { data: orgs } = await svc.from("organizations")
        .select("id, name, created_at").limit(500);
      for (const orgRow of orgs ?? []) {
        const ageDays = Math.floor(
          (now.getTime() - new Date(orgRow.created_at).getTime()) / 86400000);
        const tip = tips[ageDays];
        if (!tip) continue;
        const { data: owners } = await svc.from("organization_members")
          .select("profile_id").eq("org_id", orgRow.id).eq("role", "owner").limit(3);
        for (const owner of owners ?? []) {
          const { data: profile } = await svc.from("profiles")
            .select("email").eq("id", owner.profile_id).maybeSingle();
          if (!profile?.email) continue;
          if (await sendOnce({ orgId: orgRow.id, to: profile.email, subject: tip.subject, html: emailShell(tip.subject, `<p>Hello from YourBizz — a quick tip for <b>${escapeHtml(orgRow.name)}</b>:</p>${tip.body}`), relatedType: "onboarding_drip", windowDays: 3650 })) summary.onboardingEmails++;
        }
      }
    } catch { /* drip is best-effort */ }
  }

  /* 10) Google review requests: invoices paid in the last day */
  if (isEmailConfigured()) {
    try {
      const yesterday = new Date(now.getTime() - 86400000).toISOString();
      const { data: paidInvoices } = await svc.from("invoices")
        .select("id, org_id, customer_name, customer_email, number")
        .eq("status", "paid").gte("paid_at", yesterday)
        .not("customer_email", "is", null).limit(50);
      for (const inv of paidInvoices ?? []) {
        const sender = await identityFor(inv.org_id);
        const subject = `Thanks for choosing ${sender.businessName} — a quick review?`;
        const body = `
          <p>Hello ${escapeHtml(inv.customer_name)},</p>
          <p>Thanks for your payment on invoice <b>${escapeHtml(inv.number)}</b>.
          If you were happy with our service, a short Google review helps other
          customers find us. Search <b>${escapeHtml(sender.businessName)}</b> on Google
          and tap "Write a review".</p>`;
        if (await sendOnce({ orgId: inv.org_id, to: inv.customer_email, subject, sender, html: emailShell(subject, body, sender), relatedType: "review_request", relatedId: inv.id, windowDays: 3650 })) summary.reviewRequests++;
      }
    } catch { /* best-effort */ }
  }

  /* 11) Scheduled messages due now (email + WhatsApp channels;
         SMS has no provider wired, so it is never offered/sent) */
  {
    try {
      const { data: due } = await svc.from("scheduled_messages")
        .select("id, org_id, recipient, body, channel")
        .in("channel", ["email", "whatsapp"]).is("sent_at", null)
        .lte("send_at", now.toISOString()).limit(50);
      for (const msg of due ?? []) {
        /* Claim first so an overlapping cron run cannot send it twice;
           release the claim if the send fails so a later run retries. */
        const { data: claimed } = await svc.from("scheduled_messages")
          .update({ sent_at: now.toISOString() })
          .eq("id", msg.id).is("sent_at", null)
          .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
        if (!claimed) continue;
        const sender = msg.org_id ? await identityFor(msg.org_id) : null;
        const res = msg.channel === "whatsapp"
          ? await sendWhatsApp({ to: normalizePhone(msg.recipient), body: msg.body })
          : isEmailConfigured()
            ? await sendEmail({
                to: msg.recipient,
                subject: sender
                  ? `Message from ${sender.businessName}`
                  : "Message from your team",
                html: emailShell("Hello", `<p>${escapeHtml(msg.body)}</p>`, sender),
                sender,
              })
            : { ok: false };
        if (res.ok) {
          summary.scheduledSent++;
        } else {
          await svc.from("scheduled_messages")
            .update({ sent_at: null }).eq("id", msg.id)
            .then(() => undefined, () => undefined);
        }
      }
    } catch { /* best-effort */ }
  }

  /* 12) Schedule producers (Phase 4): task.overdue / invoice.overdue
     once per record per IST day, leave.requested once per request —
     deduped by domain_events idempotency keys, so overlapping or
     frequent cron runs never re-fire Automation. Bounded per run;
     oldest first so a backlog drains over successive days. */
  try {
    const { emitAndProcess } = await import("@/lib/integration/events");
    const { scheduleIdempotencyKey } = await import(
      "@/lib/integration/events-core");
    const istDay = istToday(now);

    const { data: overdueTasks } = await svc.from("tasks")
      .select("id, org_id, title, due_at, priority, owner_id, status")
      .in("status", ["open", "in_progress"])
      .not("due_at", "is", null).lt("due_at", now.toISOString())
      .order("due_at", { ascending: true }).limit(500)
      .then((r) => r, () => ({ data: null }));
    for (const task of overdueTasks ?? []) {
      const emitted = await emitAndProcess(svc, {
        orgId: task.org_id, eventType: "task.overdue",
        aggregateType: "task", aggregateId: task.id,
        idempotencyKey: scheduleIdempotencyKey("task.overdue", task.id, istDay),
        payload: {
          title: task.title, due_at: task.due_at,
          priority: task.priority, owner_id: task.owner_id,
          status: task.status,
        },
      }).catch(() => null);
      if (emitted && !emitted.duplicate) summary.taskOverdue++;
    }

    const { data: overdueInvoices } = await svc.from("invoices")
      .select("id, org_id, number, customer_name, customer_email, status, total_paise, amount_paid_paise, due_date")
      .in("status", ["sent", "overdue", "partially_paid"])
      .not("due_date", "is", null).lt("due_date", istDay)
      .order("due_date", { ascending: true }).limit(500)
      .then((r) => r, () => ({ data: null }));
    for (const invoice of overdueInvoices ?? []) {
      const balance = invoice.total_paise - (invoice.amount_paid_paise ?? 0);
      if (balance <= 0) continue;
      // Books status catches up with reality (sent -> overdue).
      if (invoice.status === "sent") {
        await svc.from("invoices").update({ status: "overdue" })
          .eq("id", invoice.id).eq("status", "sent")
          .then(() => undefined, () => undefined);
      }
      const emitted = await emitAndProcess(svc, {
        orgId: invoice.org_id, eventType: "invoice.overdue",
        aggregateType: "invoice", aggregateId: invoice.id,
        idempotencyKey: scheduleIdempotencyKey("invoice.overdue", invoice.id, istDay),
        payload: {
          number: invoice.number, customer_name: invoice.customer_name,
          email: invoice.customer_email, name: invoice.customer_name,
          total_paise: invoice.total_paise, balance_paise: balance,
          due_date: invoice.due_date, status: "overdue",
        },
      }).catch(() => null);
      if (emitted && !emitted.duplicate) summary.invoiceOverdue++;
    }

    // Pending requests from the last 7 days; the once-ever key means
    // each request fires exactly once even if cron was down a while.
    const { data: leaveRows } = await svc.from("leave_requests")
      .select("id, org_id, employee_id, leave_type, start_date, end_date, status, created_at")
      .eq("status", "pending")
      .gte("created_at", new Date(now.getTime() - 7 * 86400000).toISOString())
      .order("created_at", { ascending: true }).limit(500)
      .then((r) => r, () => ({ data: null }));
    if (leaveRows?.length) {
      const { data: employees } = await svc.from("employees")
        .select("id, full_name, email")
        .in("id", [...new Set(leaveRows.map((l) => l.employee_id))])
        .then((r) => r, () => ({ data: null }));
      const byId = new Map((employees ?? []).map((e) => [e.id, e]));
      for (const leave of leaveRows) {
        const employee = byId.get(leave.employee_id);
        const emitted = await emitAndProcess(svc, {
          orgId: leave.org_id, eventType: "leave.requested",
          aggregateType: "leave_request", aggregateId: leave.id,
          idempotencyKey: scheduleIdempotencyKey("leave.requested", leave.id, istDay),
          payload: {
            employee_id: leave.employee_id,
            employee_name: employee?.full_name ?? null,
            name: employee?.full_name ?? null,
            email: employee?.email ?? null,
            leave_type: leave.leave_type,
            start_date: leave.start_date, end_date: leave.end_date,
            status: leave.status,
          },
        }).catch(() => null);
        if (emitted && !emitted.duplicate) summary.leaveRequested++;
      }
    }
  } catch { /* producers are best-effort; pre-migration tables absent */ }

  return NextResponse.json({ ok: true, ...summary });
}
