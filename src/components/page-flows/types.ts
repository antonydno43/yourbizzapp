/**
 * Shared contract for functional public-page blocks (live-menu, order,
 * reservation, enquiry, catering, support, reviews-submit, newsletter,
 * whatsapp-cta, location, gallery, reviews) and the owner QA panel.
 *
 * Flow logic lives in src/lib/page-flows/*.ts (owned separately). Every
 * flow function is called as:
 *
 *   flowFn(client, orgId, payload) -> Promise<FlowResult>
 *
 * where `client` is a Supabase service-role client, `orgId` is the
 * verified workspace id, and `payload` is the validated form payload
 * (see FlowPayload). `ids` carries created record ids/numbers for
 * display + QA links, `emails` reports mail outcomes honestly, and a
 * flow must return { ok: false, error } instead of throwing for
 * expected failures. The renderer never invents success: a missing or
 * failing flow surfaces as an honest error with a retry note.
 */

export interface FlowEmailStatus {
  to?: string;
  kind?: string;
  status: string; // e.g. "sent" | "queued" | "failed" | "skipped"
  error?: string;
}

export interface FlowResult {
  ok: boolean;
  /** Created records, e.g. { orderId, orderNumber, ticketId, leadId }. */
  ids?: Record<string, string | number | null | undefined>;
  emails?: FlowEmailStatus[];
  /** Machine code: "fields" | "rate" | "unavailable" | flow-specific. */
  error?: string;
  /** Human message shown to the visitor (success or failure). */
  message?: string;
  /** True only when payment is actually confirmed paid. */
  paid?: boolean;
  /** Visitor-relevant warnings on success (e.g. photo not uploaded,
   *  already subscribed) — surfaced in the success banner, never
   *  silently dropped by normalisation. */
  warnings?: string[];
}

/** Attribution + anti-abuse metadata attached to every submission. */
export interface FlowMeta {
  pageId: string;
  pageUrl: string;
  submissionId: string;
  idempotencyKey?: string;
  utm: Record<string, string>;
  /** True when the submission comes from the owner QA panel tests. */
  isTest?: boolean;
}

export type FlowPayload = Record<string, unknown> & { meta: FlowMeta };

export type FlowFn = (
  client: unknown,
  orgId: string,
  payload: FlowPayload
) => Promise<FlowResult>;

/** Theme slice the flow components need (from resolveDesign). */
export interface FlowTheme {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  primary: string;
  accent: string;
  button: string;
  buttonText: string;
  radius: number;
  headingFont: string;
}

export interface MenuItemData {
  /** Stable key: product id when live, else block item id/name slug. */
  id: string;
  productId?: string;
  name: string;
  desc?: string;
  /** Rupees (display). The order flow re-prices server-side. */
  price: number;
  dietary: string[];
  soldOut: boolean;
  image?: string;
}

export interface MenuCategoryData {
  name: string;
  items: MenuItemData[];
}

export interface CartLine {
  item: MenuItemData;
  qty: number;
}

export type AnalyticsEventName =
  | "page_view"
  | "view_menu"
  | "add_to_cart"
  | "checkout_start"
  | "order_paid"
  | "form_submit";

/** One row in the owner QA submissions list (normalised defensively). */
export interface QaSubmission {
  id: string;
  flow: string;
  time: string;
  passed: boolean | null;
  status: string;
  records: { label: string; href?: string }[];
  emails: FlowEmailStatus[];
  message?: string;
  isTest?: boolean;
}

export interface QaMatrixRow {
  flow: string;
  label: string;
  status: string; // "pass" | "fail" | "not-run" | free text
  detail?: string;
}

export interface QaData {
  submissions: QaSubmission[];
  matrix: QaMatrixRow[];
  gaps: string[];
  /** Set when the QA flow module is absent/failing — shown honestly. */
  unavailable?: string;
}

/** Context every flow block needs: which page, where it lives, theme. */
export interface FlowBlockContext {
  orgId: string;
  pageId: string;
  pageUrl: string;
  brand: string;
  theme: FlowTheme;
}
