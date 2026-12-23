/**
 * Public page flows 1-4 — server-side logic for the renderer /
 * server-action layer. Each function takes the Supabase service
 * client + resolved orgId + plain payload and returns
 * { ok, ids, links, emails, steps, error?, data? } with per-step
 * truth (partial failures are reported, never hidden).
 *
 *   getLiveMenu(svc, orgId)                      -> LiveMenu
 *   submitOrder(svc, orgId, payload, options?)   -> FlowResult<OrderData>
 *   submitReservation(svc, orgId, payload, ...)  -> FlowResult<ReservationData>
 *   submitEnquiry(svc, orgId, payload, ...)      -> FlowResult<EnquiryData>
 *
 * Forms must send a stable idempotencyKey per rendered form so a
 * double submit returns the original result. Requires migration
 * 20261219200000_page_flows.sql for hard idempotency + QA records;
 * flows degrade gracefully (and say so in steps) before it runs.
 */
export * from "./common.ts";
export * from "./menu.ts";
export * from "./order.ts";
export * from "./reservation.ts";
export * from "./enquiry.ts";
export * from "./custom-module.ts";
export * from "./app-blocks.ts";
