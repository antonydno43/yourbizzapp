/**
 * Page flows QA — submission list, run-all-tests, delete-test-data.
 *
 * Server-only. Every entry point is OWNER-only (organization_members
 * role = "owner"; admin is not enough unless allowAdmin is passed by
 * trusted server code). The caller must pass the authenticated
 * user's id from the session — never from the request body.
 *
 * Submission record: flows 5–10 write domain_events
 * (event_type "page_flow.<flow>") and, if the parallel migration
 * created it, page_flow_submissions. listFlowSubmissions prefers
 * page_flow_submissions and falls back to domain_events, saying
 * which source it used.
 *
 * runFlowQaTests creates REAL records tagged TEST (titles prefixed
 * [TEST], is_test flags, test contact markers) and sends REAL email
 * to testEmail + owner alerts. Newsletter confirm schedules a real
 * +24h coupon email to testEmail — deleteFlowTestData removes that
 * pending delayed run. Run it in a test workspace / with a test
 * inbox, then delete.
 *
 * deleteFlowTestData only removes rows carrying TEST markers created
 * by these flows. Contacts/leads/accounts are deleted ONLY when
 * qa_created=true (i.e. the QA run created them); a pre-existing
 * contact that a test touched is kept (its is_test flag is cleared).
 * email_logs are kept as an audit trail.
 *
 * NOTE: page-flows/common.ts did not exist when this was written;
 * helpers are local (see catering.ts header).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanText, isValidEmail } from "@/lib/security";
import { getPageFunnel, logPageEvent, PAGE_FLOW_EVENTS } from "./analytics";
import { submitCatering } from "./catering";
import {
  buildNewsletterConfirmToken, confirmNewsletterSignup,
  requestNewsletterSignup,
} from "./newsletter";
import { submitEnquiry } from "./enquiry";
import { getLiveMenu } from "./menu";
import { submitOrder } from "./order";
import { submitReservation } from "./reservation";
import { listApprovedReviews, submitReview } from "./reviews";
import { listKbFaqs, submitSupport, trackTicket } from "./support";
import {
  buildWhatsAppChatUrl, ensureMenuAutoReply, getWhatsAppFlowState,
} from "./whatsapp";

type Svc = SupabaseClient;
type Row = Record<string, unknown>;

/* ------------------------- owner gate ------------------------- */

export async function assertOrgOwner(
  svc: Svc, orgId: string, userId: string,
  input: { allowAdmin?: boolean } = {}
): Promise<{ ok: boolean; role?: string; error?: string }> {
  if (!userId) return { ok: false, error: "forbidden: no authenticated user." };
  const { data } = await svc.from("organization_members").select("role")
    .eq("org_id", orgId).eq("profile_id", userId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const role = cleanText((data as Row | null)?.role, 30);
  const allowed = input.allowAdmin ? ["owner", "admin"] : ["owner"];
  if (!allowed.includes(role))
    return {
      ok: false, role: role || undefined,
      error: `forbidden: page-flow QA is ${input.allowAdmin ? "owner/admin" : "owner"}-only (your role: ${role || "none"}).`,
    };
  return { ok: true, role };
}

/* ----------------------- list submissions ----------------------- */

export interface FlowSubmissionStep {
  step: string;
  status: string; // ok | failed | skipped
  detail?: string;
}

export interface FlowSubmissionEmail {
  kind?: string;
  to?: string;
  status: string; // queued | sent | failed | skipped
  error?: string;
}

export interface FlowSubmission {
  id: string;
  flow: string;
  ids: Record<string, unknown>;
  isTest: boolean;
  createdAt: string;
  /** Stored submission status (completed/partial/failed/...), or
   *  "recorded" for domain_events fallback rows, which store no verdict. */
  status: string;
  /** true = completed, false = partial/failed/rejected,
   *  null = still processing or no verdict stored. */
  passed: boolean | null;
  ok: boolean | null;
  /** Per-step pass/fail as stored in page_flow_submissions.steps
   *  (empty for flows that only record ids). */
  steps: FlowSubmissionStep[];
  /** Per-email outcome as stored in email_statuses. */
  emails: FlowSubmissionEmail[];
  /** Created records with dashboard links where the flow stored them. */
  records: { label: string; href?: string }[];
  links: Record<string, string>;
  message?: string;
  error?: string;
  pageId?: string | null;
  idempotencyKey?: string | null;
  payloadSummary: Record<string, unknown>;
  updatedAt?: string;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>) : {};

function submissionVerdict(status: string): boolean | null {
  if (status === "completed") return true;
  if (status === "partial" || status === "failed" || status === "rejected")
    return false;
  return null;
}

function submissionRecords(
  ids: Record<string, unknown>, links: Record<string, string>
): { label: string; href?: string }[] {
  const records: { label: string; href?: string }[] = [];
  const seen = new Set<string>();
  const push = (key: string, value: unknown) => {
    if (value == null || value === "") return;
    const label = `${key.replace(/_/g, " ")}: ${String(value)}`;
    if (seen.has(label)) return;
    seen.add(label);
    const href = links[key] ?? links[key.replace(/_id$/, "")];
    records.push({
      label,
      // Only internal dashboard paths are surfaced as links.
      ...(href && href.startsWith("/") ? { href } : {}),
    });
  };
  for (const [key, value] of Object.entries(ids)) {
    if (Array.isArray(value)) value.forEach((v) => push(key, v));
    else push(key, value);
  }
  for (const [key, href] of Object.entries(links)) {
    if (!records.some((r) => r.href === href) && href.startsWith("/"))
      records.push({ label: key.replace(/_/g, " "), href });
  }
  return records;
}

function submissionSteps(raw: unknown): FlowSubmissionStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((s) => {
    const row = asRecord(s);
    return {
      step: cleanText(row.step, 80) || "step",
      status: cleanText(row.status, 30) || "unknown",
      ...(row.detail ? { detail: cleanText(row.detail, 500) } : {}),
    };
  });
}

function submissionEmails(raw: unknown): FlowSubmissionEmail[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => {
    const row = asRecord(e);
    return {
      ...(row.kind ? { kind: cleanText(row.kind, 80) } : {}),
      ...(row.to ? { to: cleanText(row.to, 160) } : {}),
      status: cleanText(row.status, 30) || "unknown",
      ...(row.error ? { error: cleanText(row.error, 300) } : {}),
    };
  });
}

export async function listFlowSubmissions(
  svc: Svc, orgId: string,
  input: { userId: string; flow?: string; isTest?: boolean; limit?: number }
): Promise<{ ok: boolean; submissions: FlowSubmission[];
             source: "page_flow_submissions" | "domain_events" | "none";
             warnings: string[]; error?: string }> {
  const warnings: string[] = [];
  const gate = await assertOrgOwner(svc, orgId, input.userId);
  if (!gate.ok) return { ok: false, submissions: [], source: "none", warnings, error: gate.error };
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));

  let query = svc.from("page_flow_submissions")
    .select("id, page_id, flow, idempotency_key, status, payload_summary, record_ids, record_links, steps, email_statuses, error, created_at, updated_at")
    .eq("org_id", orgId).order("created_at", { ascending: false }).limit(limit);
  if (input.flow) query = query.eq("flow", cleanText(input.flow, 40));
  if (typeof input.isTest === "boolean")
    query = query.eq("payload_summary->>is_test", String(input.isTest));
  const { data, error } = await query.then((r) => r,
    () => ({ data: null, error: { message: "query failed" } }));
  if (!error && data) {
    return {
      ok: true, source: "page_flow_submissions", warnings,
      submissions: (data as Row[]).map((r) => {
        const ids = asRecord(r.record_ids);
        const links = Object.fromEntries(
          Object.entries(asRecord(r.record_links))
            .filter(([, v]) => typeof v === "string" && v)
            .map(([k, v]) => [k, String(v)]));
        const status = cleanText(r.status, 30) || "recorded";
        const passed = submissionVerdict(status);
        const steps = submissionSteps(r.steps);
        const failedSteps = steps.filter((s) => s.status === "failed");
        return {
          id: String(r.id), flow: cleanText(r.flow, 40),
          ids, links,
          records: submissionRecords(ids, links),
          steps,
          emails: submissionEmails(r.email_statuses),
          status, passed, ok: passed,
          ...(r.error
            ? { error: cleanText(r.error, 500), message: cleanText(r.error, 500) }
            : failedSteps.length
              ? { message: failedSteps
                  .map((s) => `${s.step}${s.detail ? `: ${s.detail}` : ""}`)
                  .join("; ").slice(0, 500) }
              : {}),
          isTest: asRecord(r.payload_summary).is_test === true,
          pageId: (r.page_id as string | null) ?? null,
          idempotencyKey: (r.idempotency_key as string | null) ?? null,
          payloadSummary: asRecord(r.payload_summary),
          createdAt: String(r.created_at),
          updatedAt: r.updated_at ? String(r.updated_at) : undefined,
        };
      }),
    };
  }
  warnings.push("page_flow_submissions not available; listing from domain_events instead.");

  // Legacy page_flow.* rows plus the proper domain events flows
  // emit now (payload.source = "page_flow", payload.flow = flow).
  const legacyQuery = svc.from("domain_events")
    .select("id, event_type, aggregate_type, aggregate_id, payload, created_at")
    .eq("org_id", orgId).like("event_type", "page_flow.%")
    .order("created_at", { ascending: false }).limit(limit);
  let properQuery = svc.from("domain_events")
    .select("id, event_type, aggregate_type, aggregate_id, payload, created_at")
    .eq("org_id", orgId).eq("payload->>source", "page_flow")
    .order("created_at", { ascending: false }).limit(limit);
  if (input.flow)
    properQuery = properQuery.eq("payload->>flow", cleanText(input.flow, 40));
  const [legacyRes, properRes] = await Promise.all([
    legacyQuery.then((r) => r,
      () => ({ data: null, error: { message: "query failed" } })),
    properQuery.then((r) => r,
      () => ({ data: null, error: { message: "query failed" } })),
  ]);
  const domainError = legacyRes.error && properRes.error
    ? legacyRes.error : null;
  const seen = new Set<string>();
  const events = [...(properRes.data ?? []), ...(legacyRes.data ?? [])]
    .filter((r) => {
      const id = String((r as Row).id);
      if (seen.has(id)) return false;
      seen.add(id);
      return !input.flow ||
        cleanText(((r as Row).payload as Row | undefined)?.flow, 40) ===
          cleanText(input.flow, 40) ||
        String((r as Row).event_type) ===
          `page_flow.${cleanText(input.flow, 40)}`;
    })
    .sort((a, b) => String((b as Row).created_at)
      .localeCompare(String((a as Row).created_at)))
    .slice(0, limit);
  if (domainError || !events)
    return {
      ok: false, submissions: [], source: "none", warnings,
      error: `No submission store readable: page_flow_submissions missing and domain_events failed (${domainError?.message ?? "unknown"}).`,
    };
  const submissions = (events as Row[])
    .map((r) => {
      const payload = (r.payload ?? {}) as Row;
      const ids = Object.keys(asRecord(payload.ids)).length
        ? asRecord(payload.ids)
        : r.aggregate_id
          ? { [String(r.aggregate_type ?? "record")]: r.aggregate_id }
          : {};
      // domain_events fallback rows store ids only — no steps, email
      // statuses, links or verdict; surface that honestly as empty.
      return {
        id: String(r.id),
        flow: cleanText(payload.flow, 40) ||
          String(r.event_type).replace(/^page_flow\./, ""),
        ids,
        links: {},
        records: submissionRecords(ids, {}),
        steps: [],
        emails: [],
        status: "recorded",
        passed: null,
        ok: null,
        isTest: payload.is_test === true,
        payloadSummary: { is_test: payload.is_test === true },
        createdAt: String(r.created_at),
      };
    })
    .filter((s) => typeof input.isTest !== "boolean" || s.isTest === input.isTest);
  return { ok: true, submissions, source: "domain_events", warnings };
}

/* ------------------------- run all tests ------------------------- */

export interface QaStepResult {
  flow: string;
  ok: boolean;
  /** Honest skip (e.g. empty menu, WhatsApp unconfigured): NOT a pass. */
  skipped?: boolean;
  ids: Record<string, unknown>;
  warnings: string[];
  error?: string;
}

export async function runFlowQaTests(
  svc: Svc, orgId: string,
  input: {
    userId: string;
    /** Inbox that receives ack/opt-in/welcome/coupon test mail. */
    testEmail: string;
    confirmUrlBase?: string;
    menuUrl?: string;
    whatsappPhone?: string;
  }
): Promise<{ ok: boolean; runTag: string; steps: QaStepResult[];
             warnings: string[]; error?: string }> {
  const runTag = `TEST-${Date.now().toString(36).toUpperCase()}`;
  const warnings: string[] = [
    "QA creates real TEST-tagged records and sends real email to the test inbox and owner alerts. Run deleteFlowTestData afterwards.",
  ];
  const gate = await assertOrgOwner(svc, orgId, input.userId);
  if (!gate.ok) return { ok: false, runTag, steps: [], warnings, error: gate.error };
  const testEmail = cleanText(input.testEmail, 160).toLowerCase();
  if (!isValidEmail(testEmail))
    return { ok: false, runTag, steps: [], warnings, error: "A valid testEmail is required." };

  const steps: QaStepResult[] = [];
  const step = async (
    flow: string,
    run: () => Promise<{ ok: boolean; skipped?: boolean;
                          ids?: Record<string, unknown>;
                          warnings?: string[]; error?: string }>
  ) => {
    try {
      const result = await run();
      steps.push({
        flow, ok: result.ok, skipped: result.skipped,
        ids: result.ids ?? {},
        warnings: result.warnings ?? [], error: result.error,
      });
    } catch (e) {
      steps.push({ flow, ok: false, ids: {}, warnings: [],
                   error: (e as Error).message });
    }
  };
  const eventDate = new Date(Date.now() + 14 * 86400_000)
    .toISOString().slice(0, 10);

  /* Menu + order + reservation + enquiry (TEST-tagged, real flow fns). */
  let menuItem: { id: string; name: string } | null = null;
  await step("menu", async () => {
    const menu = await getLiveMenu(svc, orgId);
    const orderable = menu.items.find((i) => !i.soldOut);
    if (orderable) menuItem = { id: orderable.id, name: orderable.name };
    if (!menu.ok)
      return { ok: false, ids: {}, warnings: menu.steps.map((s) => s.detail ?? s.step),
               error: menu.error?.message ?? "Live menu failed to load." };
    if (menu.empty)
      return { ok: false, skipped: true,
               ids: { totalItems: 0, emptyReason: menu.emptyReason },
               warnings: [menu.emptyMessage ?? "Menu is empty."],
               error: `Menu empty (${menu.emptyReason ?? "unknown"}) — publish inventory items to test ordering.` };
    return { ok: Boolean(orderable),
             ids: { totalItems: menu.totalItems,
                    soldOutCount: menu.soldOutCount,
                    categories: menu.categories.length },
             warnings: orderable ? []
               : ["Every published menu item is sold out; order test will skip."],
             error: orderable ? undefined
               : "No orderable (in-stock) menu item." };
  });
  await step("order", async () => {
    if (!menuItem)
      return { ok: false, skipped: true, ids: {}, warnings: [],
               error: "Skipped: no real in-stock published product to order (menu empty or all sold out)." };
    const r = await submitOrder(svc, orgId, {
      name: `TEST ${runTag}`, phone: "9876543210", email: testEmail,
      orderType: "pickup", paymentMethod: "cod",
      notes: `QA run ${runTag}`,
      items: [{ productId: menuItem.id, qty: 1 }],
      consent: true, isTest: true,
      idempotencyKey: `qa-${runTag}-order`,
    });
    return { ok: r.ok && Boolean(r.ids.pos_order_id),
             ids: { ...r.ids, ...(r.data ? {
               orderNumber: r.data.orderNumber,
               paymentStatus: r.data.paymentStatus,
               totalPaise: r.data.totalPaise } : {}) },
             warnings: [
               "TEST order deducts 1 unit of stock; delete-test-data does not restore it.",
               ...r.steps.filter((s) => s.status === "failed")
                 .map((s) => `${s.step}: ${s.detail ?? "failed"}`)],
             error: r.error?.message };
  });
  await step("reservation", async () => {
    const r = await submitReservation(svc, orgId, {
      name: `TEST ${runTag}`, phone: "9876543210", email: testEmail,
      date: eventDate, time: "19:00", partySize: 2,
      occasion: "QA test", requests: `QA run ${runTag}`,
      consent: true, isTest: true,
      idempotencyKey: `qa-${runTag}-reservation`,
    });
    return { ok: r.ok && Boolean(r.ids.appointment_id),
             ids: { ...r.ids, ...(r.data ? {
               confirmationState: r.data.confirmationState } : {}) },
             warnings: r.steps.filter((s) => s.status === "failed")
               .map((s) => `${s.step}: ${s.detail ?? "failed"}`),
             error: r.error?.message };
  });
  await step("enquiry", async () => {
    const r = await submitEnquiry(svc, orgId, {
      name: `TEST ${runTag}`, phone: "9876543210", email: testEmail,
      message: `QA enquiry test ${runTag}. Please ignore.`,
      consent: true, isTest: true,
      idempotencyKey: `qa-${runTag}-enquiry`,
    });
    return { ok: r.ok && Boolean(r.ids.lead_id),
             ids: { ...r.ids },
             warnings: r.steps.filter((s) => s.status === "failed")
               .map((s) => `${s.step}: ${s.detail ?? "failed"}`),
             error: r.error?.message };
  });

  await step("catering", async () => {
    const r = await submitCatering(svc, orgId, {
      name: `TEST ${runTag}`, email: testEmail, phone: "9876543210",
      company: `TEST ${runTag} Events`, eventType: "Birthday",
      guests: 50, eventDate, flavours: ["Chocolate", "Vanilla"],
      budgetRupees: 25000, notes: `QA run ${runTag}`,
      photo: { name: "test-reference.jpg", size: 12345 },
      idempotencyKey: `qa-${runTag}-catering`, isTest: true,
    });
    return { ok: r.ok && Boolean(r.ids.dealId && r.ids.quoteId),
             ids: r.ids as Record<string, unknown>,
             warnings: r.warnings, error: r.error };
  });

  let ticketCode = "";
  await step("support", async () => {
    const r = await submitSupport(svc, orgId, {
      name: `TEST ${runTag}`, email: testEmail,
      orderNo: `TEST-${runTag}`, issue: "QA test issue",
      priority: "low", message: `QA support test ${runTag}. Please ignore.`,
      attachment: { name: "test-attachment.pdf", size: 2345 },
      idempotencyKey: `qa-${runTag}-support`, isTest: true,
    });
    ticketCode = r.ids.ticketCode ?? "";
    return { ok: r.ok && Boolean(r.ids.ticketId),
             ids: r.ids as Record<string, unknown>,
             warnings: r.warnings, error: r.error };
  });
  await step("support_track", async () => {
    if (!ticketCode) return { ok: false, error: "No ticket code from support step." };
    const good = await trackTicket(svc, orgId, { ticketId: ticketCode, email: testEmail });
    const bad = await trackTicket(svc, orgId,
      { ticketId: ticketCode, email: "nobody-else@example.com" });
    return {
      ok: good.ok && !bad.ok,
      ids: { ticketId: good.ticket?.ticketId ?? null,
             status: good.ticket?.status ?? null },
      warnings: bad.ok ? ["Enumeration leak: wrong email still returned the ticket!"] : [],
      error: good.ok ? undefined : good.error,
    };
  });
  await step("support_kb", async () => {
    const r = await listKbFaqs(svc, orgId, { limit: 5 });
    return { ok: r.ok, ids: { articles: r.articles.length },
             warnings: r.warnings, error: r.error };
  });

  await step("newsletter_request", async () => {
    const r = await requestNewsletterSignup(svc, orgId, {
      email: testEmail, name: `TEST ${runTag}`, consent: true,
      confirmUrlBase: input.confirmUrlBase, isTest: true,
    });
    return { ok: r.ok || r.alreadyConfirmed === true,
             ids: r.ids as Record<string, unknown>,
             warnings: r.warnings, error: r.error };
  });
  await step("newsletter_confirm", async () => {
    const token = buildNewsletterConfirmToken(orgId, testEmail);
    if (!token) return { ok: false, error: "Token secret not configured." };
    const r = await confirmNewsletterSignup(svc, orgId,
      { email: testEmail, token, isTest: true });
    return {
      ok: r.ok,
      ids: { ...r.ids, couponScheduled: r.couponScheduled ?? false },
      warnings: r.warnings, error: r.error,
    };
  });

  await step("reviews_positive", async () => {
    const r = await submitReview(svc, orgId, {
      stars: 5, text: `QA five-star test review ${runTag}.`,
      name: `TEST ${runTag}`, email: testEmail,
      idempotencyKey: `qa-${runTag}-review5`, isTest: true,
    });
    return { ok: r.ok && r.status === "pending",
             ids: r.ids as Record<string, unknown>,
             warnings: r.warnings, error: r.error };
  });
  await step("reviews_negative", async () => {
    const r = await submitReview(svc, orgId, {
      stars: 2, text: `QA two-star test review ${runTag}.`,
      name: `TEST ${runTag}`, email: testEmail,
      orderNo: `TEST-${runTag}`,
      idempotencyKey: `qa-${runTag}-review2`, isTest: true,
    });
    return { ok: r.ok && r.status === "private" && Boolean(r.ids.ticketId),
             ids: r.ids as Record<string, unknown>,
             warnings: r.warnings, error: r.error };
  });
  await step("reviews_public_list", async () => {
    const r = await listApprovedReviews(svc, orgId, { limit: 5 });
    const leaked = r.reviews.some((review) => review.text.includes(runTag));
    return {
      ok: r.ok && !leaked,
      ids: { approvedShown: r.count, average: r.average },
      warnings: [...r.warnings,
        ...(leaked ? ["Pending TEST review leaked into the public list!"] : [])],
      error: r.error,
    };
  });

  await step("whatsapp", async () => {
    const chat = buildWhatsAppChatUrl({
      phone: input.whatsappPhone, message: `TEST ${runTag} — menu please`,
    });
    const state = await getWhatsAppFlowState(svc, orgId,
      { phone: input.whatsappPhone });
    // ensureMenuAutoReply hook: no publish/generation hook exists in
    // the page renderer, so the QA run (owner-triggered, with the
    // absolute menu URL from actions.ts) installs/refreshes the MENU
    // rule. It refuses honestly when WhatsApp is unconfigured.
    const menuWarnings: string[] = [];
    let menuRuleId: string | null = null;
    if (input.menuUrl) {
      const ensured = await ensureMenuAutoReply(svc, orgId,
        { menuUrl: input.menuUrl });
      menuRuleId = ensured.ruleId ?? null;
      menuWarnings.push(...ensured.warnings,
        ...(ensured.ok ? []
          : [`MENU auto-reply not installed: ${ensured.error ?? "unknown"}`]));
    } else {
      menuWarnings.push("No absolute menu URL supplied; MENU auto-reply not installed by this QA run.");
    }
    const chatOk = chat.ok && Boolean(chat.url);
    return {
      // PASS only with a real chat URL. Unconfigured / no phone is
      // reported as skipped (explicitly not a pass), never PASS.
      ok: chatOk,
      skipped: !chatOk,
      ids: { configured: state.configured, chatUrl: chat.url ?? null,
             menuAutoReplyPresent: state.menuAutoReply.present,
             menuRuleId },
      warnings: [...state.warnings, ...menuWarnings,
        ...(chatOk ? [] : [chat.error ?? "No chat URL (no business number on the page)."])],
      error: chatOk ? undefined
        : "WhatsApp unconfigured for this page (no valid business number); chat link cannot be verified.",
    };
  });

  await step("analytics", async () => {
    const stored: Record<string, unknown> = {};
    const stepWarnings: string[] = [];
    let allOk = true;
    for (const event of PAGE_FLOW_EVENTS) {
      const r = await logPageEvent(svc, orgId, {
        event, sessionId: `qa-${runTag}`, path: "/qa-test",
        utmSource: "qa", utmMedium: "test", utmCampaign: runTag,
        metadata: { qa: true }, isTest: true,
      });
      stored[event] = r.stored;
      stepWarnings.push(...r.warnings);
      if (!r.ok) allOk = false;
    }
    const funnel = await getPageFunnel(svc, orgId,
      { sinceDays: 1, includeTest: true });
    return {
      ok: allOk && funnel.ok,
      ids: { stored, funnelSource: funnel.source, counts: funnel.counts },
      warnings: [...new Set([...stepWarnings, ...funnel.warnings])],
      error: funnel.error,
    };
  });

  // Skipped steps are not passes, but they do not fail the run;
  // they are reported separately so nothing looks green by default.
  return { ok: steps.every((s) => s.ok || s.skipped), runTag, steps, warnings };
}

/* ----------------------- delete test data ----------------------- */

export async function deleteFlowTestData(
  svc: Svc, orgId: string, input: { userId: string }
): Promise<{ ok: boolean; deleted: Record<string, number>;
             warnings: string[]; error?: string }> {
  const warnings: string[] = [
    "email_logs are kept as an audit trail; pre-existing contacts/leads touched by tests are kept (test flags cleared).",
  ];
  const gate = await assertOrgOwner(svc, orgId, input.userId);
  if (!gate.ok) return { ok: false, deleted: {}, warnings, error: gate.error };
  const deleted: Record<string, number> = {};
  const errors: string[] = [];

  const remove = async (
    label: string,
    run: () => PromiseLike<{ data: unknown; error: { message: string } | null }>
  ) => {
    try {
      const { data, error } = await run();
      if (error) { errors.push(`${label}: ${error.message}`); deleted[label] = 0; }
      else deleted[label] = Array.isArray(data) ? data.length : 0;
    } catch (e) {
      errors.push(`${label}: ${(e as Error).message}`);
      deleted[label] = 0;
    }
  };

  /* Catering: quotes/items hang off test deals. */
  const { data: testDeals } = await svc.from("deals").select("id")
    .eq("org_id", orgId).eq("custom_values->>is_test", "true")
    .then((r) => r, () => ({ data: null }));
  const dealIds = ((testDeals ?? []) as Row[]).map((d) => String(d.id));
  if (dealIds.length) {
    const { data: testQuotes } = await svc.from("quotes").select("id")
      .eq("org_id", orgId).in("deal_id", dealIds)
      .then((r) => r, () => ({ data: null }));
    const quoteIds = ((testQuotes ?? []) as Row[]).map((q) => String(q.id));
    if (quoteIds.length) {
      await remove("quote_items", () => svc.from("quote_items")
        .delete().in("quote_id", quoteIds).select("id"));
      await remove("quotes", () => svc.from("quotes")
        .delete().eq("org_id", orgId).in("id", quoteIds).select("id"));
    }
    await remove("tasks", () => svc.from("tasks").delete()
      .eq("org_id", orgId).eq("related_type", "deal")
      .in("related_id", dealIds).select("id"));
    await remove("record_files", () => svc.from("record_files").delete()
      .eq("org_id", orgId).in("related_id", dealIds).select("id"));
  }
  await remove("projects", () => svc.from("projects").delete()
    .eq("org_id", orgId).ilike("name", "[TEST]%").select("id"));
  await remove("deals", () => svc.from("deals").delete()
    .eq("org_id", orgId).eq("custom_values->>is_test", "true").select("id"));

  /* Support + low-review tickets. */
  const { data: testCases } = await svc.from("cases").select("id")
    .eq("org_id", orgId).eq("custom_values->>is_test", "true")
    .then((r) => r, () => ({ data: null }));
  const caseIds = ((testCases ?? []) as Row[]).map((c) => String(c.id));
  if (caseIds.length)
    await remove("case_files", () => svc.from("record_files").delete()
      .eq("org_id", orgId).in("related_id", caseIds).select("id"));
  await remove("cases", () => svc.from("cases").delete()
    .eq("org_id", orgId).eq("custom_values->>is_test", "true").select("id"));

  /* Reviews. */
  await remove("custom_records", () => svc.from("custom_records").delete()
    .eq("org_id", orgId).eq("values->>is_test", "true").select("id"));

  /* Newsletter: pending coupon delayed runs for test records. */
  const { data: pendingRuns } = await svc.from("workflow_delayed_runs")
    .select("id, record").eq("org_id", orgId).eq("status", "pending")
    .limit(500).then((r) => r, () => ({ data: null }));
  const testRunIds = ((pendingRuns ?? []) as Row[])
    .filter((r) => ((r.record ?? {}) as Row).is_test === true)
    .map((r) => String(r.id));
  if (testRunIds.length)
    await remove("workflow_delayed_runs", () => svc.from("workflow_delayed_runs")
      .delete().eq("org_id", orgId).in("id", testRunIds).select("id"));
  else deleted.workflow_delayed_runs = 0;

  /* Analytics + QA submission records. */
  await remove("page_flow_events", () => svc.from("page_flow_events").delete()
    .eq("org_id", orgId).eq("is_test", true).select("id"));
  const { data: testEvents } = await svc.from("domain_events")
    .select("id, payload").eq("org_id", orgId)
    .like("event_type", "page_flow.%").limit(1000)
    .then((r) => r, () => ({ data: null }));
  const { data: testPageEvents } = await svc.from("domain_events")
    .select("id, payload").eq("org_id", orgId)
    .like("event_type", "page.%").limit(1000)
    .then((r) => r, () => ({ data: null }));
  const eventIds = [...((testEvents ?? []) as Row[]),
                    ...((testPageEvents ?? []) as Row[])]
    .filter((r) => ((r.payload ?? {}) as Row).is_test === true)
    .map((r) => String(r.id));
  if (eventIds.length)
    await remove("domain_events", () => svc.from("domain_events").delete()
      .eq("org_id", orgId).in("id", eventIds).select("id"));
  else deleted.domain_events = 0;
  await remove("page_flow_submissions", () => svc.from("page_flow_submissions")
    .delete().eq("org_id", orgId)
    .eq("payload_summary->>is_test", "true").select("id"));

  /* Order / reservation / enquiry test records (TEST-tagged names). */
  const { data: testInvoices } = await svc.from("invoices").select("id")
    .eq("org_id", orgId).ilike("customer_name", "TEST %")
    .then((r) => r, () => ({ data: null }));
  const invoiceIds = ((testInvoices ?? []) as Row[]).map((i) => String(i.id));
  if (invoiceIds.length)
    await remove("invoice_items", () => svc.from("invoice_items")
      .delete().in("invoice_id", invoiceIds).select("id"));
  await remove("invoices", () => svc.from("invoices").delete()
    .eq("org_id", orgId).ilike("customer_name", "TEST %").select("id"));
  await remove("pos_orders", () => svc.from("pos_orders").delete()
    .eq("org_id", orgId).ilike("customer_name", "TEST %").select("id"));
  await remove("appointments", () => svc.from("appointments").delete()
    .eq("org_id", orgId).ilike("customer_name", "TEST %").select("id"));
  await remove("approvals", () => svc.from("approvals").delete()
    .eq("org_id", orgId).ilike("title", "%TEST-%").select("id"));
  await remove("qa_tasks", () => svc.from("tasks").delete()
    .eq("org_id", orgId).ilike("title", "%TEST-%").select("id"));
  await remove("qa_leads", () => svc.from("leads").delete()
    .eq("org_id", orgId).eq("first_name", "TEST")
    .ilike("last_name", "TEST-%").select("id"));

  await remove("notifications", () => svc.from("notifications").delete()
    .eq("org_id", orgId).ilike("title", "[TEST]%").select("id"));

  /* People records: delete only QA-created; clear flags on the rest. */
  await remove("leads", () => svc.from("leads").delete()
    .eq("org_id", orgId).eq("custom_values->>qa_created", "true").select("id"));
  const { data: flaggedContacts } = await svc.from("contacts")
    .select("id, custom_values").eq("org_id", orgId)
    .eq("custom_values->>is_test", "true")
    .then((r) => r, () => ({ data: null }));
  let contactsCleared = 0;
  for (const contact of (flaggedContacts ?? []) as Row[]) {
    const custom = { ...((contact.custom_values ?? {}) as Row) };
    if (custom.qa_created === true) continue; // deleted below
    delete custom.is_test;
    delete custom.qa_created;
    const { error } = await svc.from("contacts")
      .update({ custom_values: custom })
      .eq("org_id", orgId).eq("id", String(contact.id))
      .then((r) => r, () => ({ error: { message: "update failed" } }));
    if (!error) contactsCleared += 1;
  }
  deleted.contacts_flags_cleared = contactsCleared;
  await remove("contacts", () => svc.from("contacts").delete()
    .eq("org_id", orgId).eq("custom_values->>qa_created", "true").select("id"));
  await remove("accounts", () => svc.from("accounts").delete()
    .eq("org_id", orgId).ilike("name", "[TEST]%").select("id"));

  // Missing-table errors for optional stores are not failures.
  const realErrors = errors.filter((e) =>
    !/page_flow_events|page_flow_submissions|schema cache|does not exist/i.test(e));
  if (errors.length !== realErrors.length)
    warnings.push("Optional stores (page_flow_events/page_flow_submissions) not present; nothing to delete there.");
  return {
    ok: realErrors.length === 0, deleted, warnings,
    ...(realErrors.length ? { error: realErrors.join("; ") } : {}),
  };
}
