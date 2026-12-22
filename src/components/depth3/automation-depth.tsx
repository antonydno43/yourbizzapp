import { createClient } from "@/lib/supabase/server";
import { Card, Badge } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { retryOutboxEvent } from "@/app/dashboard/depth3-actions";
import { SubmitButton } from "@/components/submit-button";

/**
 * Automation delivery health: failed + dead-letter outbox rows for
 * THIS workspace, with retry. (This component used to duplicate the
 * workflow list; the single list now lives on the Automation page.)
 * Members have SELECT on event_outbox; the retry action writes via
 * the service role after an org + role check.
 */
export async function AutomationOutboxPanel({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const { data: rows, error } = await supabase
    .from("event_outbox")
    .select("id, consumer, status, attempts, max_attempts, last_error, next_attempt_at, created_at")
    .eq("org_id", orgId)
    .in("status", ["failed", "dead"])
    .order("created_at", { ascending: false })
    .limit(20)
    .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));

  return (
    <Card className="overflow-hidden">
      <div className="bg-gradient-to-r from-indigo-700 via-violet-600 to-fuchsia-600 px-5 py-4 text-white">
        <h2 className="font-bold">⚡ Delivery health — failed &amp; dead-letter</h2>
        <p className="text-sm text-white/85">
          Cross-app events that could not be delivered to a consumer (workflows, webhooks, timeline).
          Retry re-queues the delivery; already-handled workflows are never re-run.
        </p>
      </div>
      {error ? (
        <p className="px-5 py-5 text-sm text-amber-700">
          Delivery queue isn&apos;t readable yet — run migration
          20261219160000_cross_app_events.sql in Supabase, then this panel shows failed deliveries.
        </p>
      ) : (rows ?? []).length === 0 ? (
        <p className="px-5 py-5 text-sm text-emerald-700">
          ✓ No failed or dead-letter deliveries in this workspace.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {(rows ?? []).map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">
                  {row.consumer} delivery
                  <span className="ml-2">
                    <Badge tone={row.status === "dead" ? "red" : "amber"}>
                      {row.status === "dead" ? "dead-letter" : "failed — retrying"}
                    </Badge>
                  </span>
                </p>
                <p className="mt-0.5 truncate text-xs text-slate-500">
                  Attempt {row.attempts}/{row.max_attempts} · {fmtDateTime(row.created_at)}
                  {row.status === "failed" && row.next_attempt_at
                    ? ` · next retry ${fmtDateTime(row.next_attempt_at)}` : ""}
                  {row.last_error ? ` · ${row.last_error}` : ""}
                </p>
              </div>
              <form action={retryOutboxEvent}>
                <input type="hidden" name="outbox_id" value={row.id} />
                <SubmitButton pendingText="Retrying…"
                  className="rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-bold text-indigo-700 hover:border-indigo-400">
                  ↻ Retry delivery
                </SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
