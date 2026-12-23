/**
 * Paid invoice → linked deal Closed Won (P0, MASTER_AUDIT §2.9).
 *
 * The chain deal → quote → invoice existed, but nothing closed the
 * loop: a fully paid quote-linked invoice left the deal open forever,
 * so pipeline and Books could disagree indefinitely. This runs from
 * the central invoice.paid emission (events.ts emitAndProcess), so
 * every payment path that emits the event — manual mark-paid, part
 * payment completing, Razorpay webhook, Urbis record-payment — gets
 * the same behaviour with no per-caller wiring to forget.
 *
 * Rules: only a quote-linked invoice with a deal; only when the
 * invoice is actually paid in full; never resurrect a Closed Lost
 * deal; already-won is a no-op (idempotent under event re-delivery).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export function isWonStageName(stage: string | null | undefined): boolean {
  return /^(won|closed won)$/i.test((stage ?? "").trim());
}

export function isLostStageName(stage: string | null | undefined): boolean {
  return /^(lost|closed lost)$/i.test((stage ?? "").trim());
}

/** Pure decision, pinned by tests. */
export function shouldCloseDealWon(input: {
  invoiceStatus: string | null | undefined;
  dealStage: string | null | undefined;
  stageIsClosedWon?: boolean | null;
  stageIsClosedLost?: boolean | null;
}): boolean {
  if (input.invoiceStatus !== "paid") return false;
  if (input.stageIsClosedWon === true || isWonStageName(input.dealStage))
    return false; // already won
  if (input.stageIsClosedLost === true || isLostStageName(input.dealStage))
    return false; // never resurrect a lost deal on a late payment
  return true;
}

export interface PaidDealWonResult {
  dealId: string;
  stage: string;
  changed: boolean;
}

export async function closeDealForPaidInvoice(
  client: SupabaseClient,
  orgId: string,
  invoiceId: string
): Promise<PaidDealWonResult | null> {
  const { data: invoice } = await client
    .from("invoices")
    .select("id, status, quote_id")
    .eq("id", invoiceId)
    .eq("org_id", orgId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const inv = invoice as
    | { id: string; status: string; quote_id: string | null }
    | null;
  if (!inv?.quote_id || inv.status !== "paid") return null;

  const { data: quote } = await client
    .from("quotes")
    .select("id, deal_id")
    .eq("id", inv.quote_id)
    .eq("org_id", orgId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const dealId = (quote as { deal_id: string | null } | null)?.deal_id;
  if (!dealId) return null;

  const { data: deal } = await client
    .from("deals")
    .select("id, stage, pipeline_id")
    .eq("id", dealId)
    .eq("org_id", orgId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const dealRow = deal as
    | { id: string; stage: string; pipeline_id: string | null }
    | null;
  if (!dealRow) return null;

  // Stage flags for the deal's current stage (pipeline-scoped first).
  let stageQuery = client
    .from("deal_stages")
    .select("is_closed_won, is_closed_lost")
    .eq("org_id", orgId)
    .eq("name", dealRow.stage);
  if (dealRow.pipeline_id)
    stageQuery = stageQuery.eq("pipeline_id", dealRow.pipeline_id);
  const { data: stageRow } = await stageQuery
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const flags = stageRow as
    | { is_closed_won: boolean; is_closed_lost: boolean }
    | null;

  if (
    !shouldCloseDealWon({
      invoiceStatus: inv.status,
      dealStage: dealRow.stage,
      stageIsClosedWon: flags?.is_closed_won ?? null,
      stageIsClosedLost: flags?.is_closed_lost ?? null,
    })
  ) {
    return { dealId, stage: dealRow.stage, changed: false };
  }

  // The won stage of THIS deal's pipeline (name may be "Won", not
  // "Closed Won"); fall back to the canonical name.
  let wonQuery = client
    .from("deal_stages")
    .select("name")
    .eq("org_id", orgId)
    .eq("is_closed_won", true);
  if (dealRow.pipeline_id)
    wonQuery = wonQuery.eq("pipeline_id", dealRow.pipeline_id);
  const { data: wonStage } = await wonQuery
    .limit(1)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const wonName =
    (wonStage as { name: string } | null)?.name ?? "Closed Won";

  // Conditional on the stage we read, so a concurrent manual move
  // is never clobbered.
  const { data: updated, error } = await client
    .from("deals")
    .update({ stage: wonName, probability: 100 })
    .eq("id", dealId)
    .eq("org_id", orgId)
    .eq("stage", dealRow.stage)
    .select("id")
    .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
  if (error || !updated?.length)
    return { dealId, stage: dealRow.stage, changed: false };
  return { dealId, stage: wonName, changed: true };
}
