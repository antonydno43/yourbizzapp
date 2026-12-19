/**
 * Page flow 10 — Page analytics events + funnel/KPI aggregation.
 *
 * Server-only; service client + orgId + payload in, honest results out.
 *
 * Existing storage (verified): pages.views counter +
 * increment_page_view(org, slug) RPC (pages-pro migration) and
 * leads.page_id enquiry attribution. There is NO page-events table,
 * so per-event/UTM history has nowhere first-class to live yet.
 *
 * MIGRATION NEED for the coordinator: the landed
 * 20261219200000_page_flows.sql does NOT create page_flow_events
 * (verified) — a follow-up additive migration is needed:
 *
 *   create table if not exists public.page_flow_events (
 *     id uuid primary key default gen_random_uuid(),
 *     org_id uuid not null references public.organizations(id) on delete cascade,
 *     page_id uuid references public.pages(id) on delete set null,
 *     event_type text not null check (event_type in
 *       ('page_view','view_menu','add_to_cart','checkout_start',
 *        'order_paid','form_submit')),
 *     session_id text, path text, referrer text,
 *     utm_source text, utm_medium text, utm_campaign text,
 *     metadata jsonb not null default '{}'::jsonb,
 *     is_test boolean not null default false,
 *     created_at timestamptz not null default now()
 *   );
 *   create index ... on page_flow_events (org_id, created_at desc);
 *   create index ... on page_flow_events (org_id, event_type, created_at desc);
 *   RLS: member select; service_role all; NO anon insert (server
 *   action inserts with the service client after rate limiting).
 *   Table-level GRANTs alongside RLS (Dec 18 lesson).
 *
 * Until that lands, logPageEvent degrades honestly:
 *  - page_view with a slug → increment_page_view counter ("page_counter")
 *  - any event → domain_events row event_type "page.<event>"
 *    ("domain_events", if the cross-app-events migration is applied)
 *  - neither available → ok:false, stored:"none". Never fake-stored.
 * getPageFunnel reads page_flow_events when present, else aggregates
 * the domain_events fallback + pages.views, and says which source it
 * used. UTM breakdown only exists where events were stored with UTM.
 *
 * NOTE: page-flows/common.ts did not exist when this was written.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { rateLimit } from "@/lib/rate-limit";
import { cleanText } from "@/lib/security";

type Svc = SupabaseClient;
type Row = Record<string, unknown>;

export const PAGE_FLOW_EVENTS = [
  "page_view", "view_menu", "add_to_cart",
  "checkout_start", "order_paid", "form_submit",
] as const;
export type PageFlowEvent = (typeof PAGE_FLOW_EVENTS)[number];

export interface LogPageEventPayload {
  event: PageFlowEvent | string;
  pageId?: string;
  /** Needed for the page-counter fallback on page_view. */
  pageSlug?: string;
  sessionId?: string;
  path?: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  /** Small facts only (amount_paise, item_count, form name). No PII. */
  metadata?: Record<string, unknown>;
  ip?: string;
  isTest?: boolean;
}

export interface LogPageEventResult {
  ok: boolean;
  stored: "page_flow_events" | "page_counter" | "domain_events" | "none";
  warnings: string[];
  error?: string;
}

const isMissingTable = (message: string) =>
  /page_flow_events|domain_events|schema cache|does not exist|42P01|PGRST20[45]/i.test(message);

export async function logPageEvent(
  svc: Svc, orgId: string, payload: LogPageEventPayload
): Promise<LogPageEventResult> {
  const warnings: string[] = [];
  const event = cleanText(payload.event, 40);
  if (!(PAGE_FLOW_EVENTS as readonly string[]).includes(event))
    return { ok: false, stored: "none", warnings,
             error: `Unknown event "${event}". Allowed: ${PAGE_FLOW_EVENTS.join(", ")}.` };
  const bucket = cleanText(payload.sessionId, 80) || payload.ip || "unknown";
  if (!rateLimit(`page-flow-analytics:${orgId}:${bucket}`, 240, 60_000))
    return { ok: false, stored: "none", warnings, error: "rate_limited" };

  const isTest = payload.isTest === true;
  const utm = {
    utm_source: cleanText(payload.utmSource, 120) || null,
    utm_medium: cleanText(payload.utmMedium, 120) || null,
    utm_campaign: cleanText(payload.utmCampaign, 120) || null,
  };

  /* 1) First-class table (coordinator migration). */
  const { error: insertError } = await svc.from("page_flow_events").insert({
    org_id: orgId, page_id: payload.pageId ?? null, event_type: event,
    session_id: cleanText(payload.sessionId, 80) || null,
    path: cleanText(payload.path, 300) || null,
    referrer: cleanText(payload.referrer, 300) || null,
    ...utm, metadata: payload.metadata ?? {}, is_test: isTest,
  }).then((r) => r, () => ({ error: { message: "insert failed" } }));
  if (!insertError) return { ok: true, stored: "page_flow_events", warnings };
  if (!isMissingTable(insertError.message))
    warnings.push(`page_flow_events insert failed (${insertError.message}); trying fallbacks.`);
  else
    warnings.push("page_flow_events table not present yet (coordinator migration 20261219200000_page_flows.sql); using fallback storage.");

  /* 2) page_view counter fallback (existing RPC). */
  if (event === "page_view" && payload.pageSlug && !isTest) {
    const { error: rpcError } = await svc.rpc("increment_page_view", {
      p_org_id: orgId, p_slug: cleanText(payload.pageSlug, 120),
    }).then((r) => r, () => ({ error: { message: "rpc failed" } }));
    if (!rpcError) {
      warnings.push("View counted on pages.views only; UTM/session for this view were not stored.");
      return { ok: true, stored: "page_counter", warnings };
    }
    warnings.push(`increment_page_view failed (${rpcError.message}).`);
  }

  /* 3) domain_events fallback (existing cross-app event store). */
  const { error: domainError } = await svc.from("domain_events").insert({
    org_id: orgId, event_type: `page.${event}`,
    aggregate_type: "page",
    aggregate_id: payload.pageId ?? null,
    payload: {
      flow: "analytics", event, is_test: isTest,
      page_id: payload.pageId ?? null,
      page_slug: cleanText(payload.pageSlug, 120) || null,
      session_id: cleanText(payload.sessionId, 80) || null,
      path: cleanText(payload.path, 300) || null,
      referrer: cleanText(payload.referrer, 300) || null,
      ...utm, metadata: payload.metadata ?? {},
    },
  }).then((r) => r, () => ({ error: { message: "insert failed" } }));
  if (!domainError) return { ok: true, stored: "domain_events", warnings };

  return {
    ok: false, stored: "none", warnings,
    error: `Event not stored anywhere: page_flow_events missing/failed and domain_events failed (${domainError.message}). Apply the page-flows migration.`,
  };
}

/** Convenience wrapper for the page renderer. */
export async function logPageView(
  svc: Svc, orgId: string,
  payload: Omit<LogPageEventPayload, "event">
): Promise<LogPageEventResult> {
  return logPageEvent(svc, orgId, { ...payload, event: "page_view" });
}

export interface PageFunnelResult {
  ok: boolean;
  source: "page_flow_events" | "domain_events_fallback" | "none";
  sinceDays: number;
  counts: Record<PageFlowEvent, number>;
  /** Step conversion % (null when the denominator is 0). */
  conversion: {
    viewToMenu: number | null; menuToCart: number | null;
    cartToCheckout: number | null; checkoutToPaid: number | null;
    viewToPaid: number | null; viewToFormSubmit: number | null;
  };
  utmSources: { source: string; events: number }[];
  /** Lifetime pages.views total (only meaningful in fallback mode,
   *  where stored page_view events undercount historical views). */
  lifetimePageViews: number | null;
  warnings: string[];
  error?: string;
}

const pct = (num: number, den: number): number | null =>
  den > 0 ? Math.round((num / den) * 1000) / 10 : null;

export async function getPageFunnel(
  svc: Svc, orgId: string,
  input: { pageId?: string; sinceDays?: number; includeTest?: boolean } = {}
): Promise<PageFunnelResult> {
  const warnings: string[] = [];
  const sinceDays = Math.max(1, Math.min(365, Math.floor(input.sinceDays ?? 30)));
  const since = new Date(Date.now() - sinceDays * 86400_000).toISOString();
  const counts = Object.fromEntries(
    PAGE_FLOW_EVENTS.map((e) => [e, 0])) as Record<PageFlowEvent, number>;
  const finish = (
    source: PageFunnelResult["source"],
    utmSources: { source: string; events: number }[],
    lifetimePageViews: number | null
  ): PageFunnelResult => ({
    ok: source !== "none", source, sinceDays, counts,
    conversion: {
      viewToMenu: pct(counts.view_menu, counts.page_view),
      menuToCart: pct(counts.add_to_cart, counts.view_menu),
      cartToCheckout: pct(counts.checkout_start, counts.add_to_cart),
      checkoutToPaid: pct(counts.order_paid, counts.checkout_start),
      viewToPaid: pct(counts.order_paid, counts.page_view),
      viewToFormSubmit: pct(counts.form_submit, counts.page_view),
    },
    utmSources, lifetimePageViews, warnings,
    ...(source === "none"
      ? { error: "No analytics storage available (page_flow_events and domain_events both missing). Apply the page-flows migration." }
      : {}),
  });

  /* Preferred: page_flow_events exact counts per event type. */
  let tableMissing = false;
  for (const event of PAGE_FLOW_EVENTS) {
    let q = svc.from("page_flow_events")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId).eq("event_type", event).gte("created_at", since);
    if (input.pageId) q = q.eq("page_id", input.pageId);
    if (!input.includeTest) q = q.eq("is_test", false);
    const { count, error } = await q.then((r) => r,
      () => ({ count: null, error: { message: "query failed" } }));
    if (error) {
      if (isMissingTable(error.message)) { tableMissing = true; break; }
      warnings.push(`Count for ${event} failed (${error.message}).`);
    } else counts[event] = count ?? 0;
  }
  if (!tableMissing) {
    let utmQuery = svc.from("page_flow_events")
      .select("utm_source").eq("org_id", orgId)
      .gte("created_at", since).not("utm_source", "is", null).limit(5000);
    if (input.pageId) utmQuery = utmQuery.eq("page_id", input.pageId);
    if (!input.includeTest) utmQuery = utmQuery.eq("is_test", false);
    const { data } = await utmQuery.then((r) => r, () => ({ data: null }));
    const bySource = new Map<string, number>();
    for (const row of (data ?? []) as Row[]) {
      const source = cleanText(row.utm_source, 120) || "(none)";
      bySource.set(source, (bySource.get(source) ?? 0) + 1);
    }
    if (((data ?? []) as Row[]).length >= 5000)
      warnings.push("UTM breakdown sampled at 5000 events; counts above remain exact.");
    return finish("page_flow_events",
      Array.from(bySource, ([source, events]) => ({ source, events }))
        .sort((a, b) => b.events - a.events).slice(0, 10),
      null);
  }

  /* Fallback: domain_events page.* rows + lifetime pages.views. */
  warnings.push("page_flow_events not present; funnel aggregated from domain_events fallback rows, which only cover events logged since this module shipped.");
  const { data: rows, error: domainError } = await svc.from("domain_events")
    .select("event_type, payload").eq("org_id", orgId)
    .like("event_type", "page.%").gte("created_at", since).limit(10000)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  if (domainError) {
    warnings.push(`domain_events read failed (${domainError.message}).`);
    return finish("none", [], null);
  }
  const bySource = new Map<string, number>();
  for (const row of (rows ?? []) as Row[]) {
    const payload = (row.payload ?? {}) as Row;
    if (!input.includeTest && payload.is_test === true) continue;
    if (input.pageId && payload.page_id !== input.pageId) continue;
    const event = String(row.event_type).replace(/^page\./, "") as PageFlowEvent;
    if (event in counts) counts[event] += 1;
    const source = cleanText(payload.utm_source, 120);
    if (source) bySource.set(source, (bySource.get(source) ?? 0) + 1);
  }
  if (((rows ?? []) as Row[]).length >= 10000)
    warnings.push("Fallback funnel capped at 10000 event rows; apply the page-flows migration for exact counts.");

  let lifetimePageViews: number | null = null;
  let pagesQuery = svc.from("pages").select("views").eq("org_id", orgId);
  if (input.pageId) pagesQuery = pagesQuery.eq("id", input.pageId);
  const { data: pages } = await pagesQuery.then((r) => r, () => ({ data: null }));
  if (pages)
    lifetimePageViews = (pages as Row[])
      .reduce((sum, p) => sum + Number(p.views ?? 0), 0);
  if (lifetimePageViews !== null && counts.page_view === 0)
    warnings.push("No stored page_view events in range; lifetimePageViews is the all-time pages.views counter, not a range count.");

  return finish("domain_events_fallback",
    Array.from(bySource, ([source, events]) => ({ source, events }))
      .sort((a, b) => b.events - a.events).slice(0, 10),
    lifetimePageViews);
}
