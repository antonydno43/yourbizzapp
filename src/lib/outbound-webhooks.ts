import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/server";
import { isPublicHttpsUrl } from "@/lib/hardening";

/**
 * Fire outbound webhooks for an org event. Payloads are signed with
 * HMAC-SHA256 (X-YourBizz-Signature) so receivers can verify them;
 * when the payload carries a domain event_id it is also sent as
 * X-YourBizz-Event-Id so receivers can dedupe at-least-once retries.
 *
 * Never throws (direct callers stay best-effort), but failures are
 * REPORTED in the result: the outbox consumer throws on failed > 0
 * so the delivery retries with backoff and eventually dead-letters
 * instead of being marked done. A lookup/client failure counts as a
 * failure, never as "no subscribers".
 */
export interface WebhookDeliveryResult {
  attempted: number;
  delivered: number;
  failed: number;
  failures: string[];
}

const CONCURRENCY = 10;

export async function fireOutboundWebhooks(
  orgId: string,
  event: "lead.created" | "deal.won" | "invoice.paid" | "form.submitted"
    | "custom_record.created" | "custom_record.updated" | "custom_record.deleted",
  payload: Record<string, unknown>,
  deps: {
    svc?: SupabaseClient;
    fetchFn?: typeof fetch;
  } = {}
): Promise<WebhookDeliveryResult> {
  const result: WebhookDeliveryResult = {
    attempted: 0, delivered: 0, failed: 0, failures: [],
  };
  try {
    const svc = deps.svc ?? (await createServiceClient().catch(() => null));
    if (!svc) {
      result.failed = 1;
      result.failures.push("service client unavailable");
      return result;
    }
    const { data: hooks, error: lookupError } = await svc
      .from("outbound_webhooks")
      .select("url, secret")
      .eq("org_id", orgId)
      .eq("event", event)
      .eq("active", true)
      .order("created_at", { ascending: true })
      .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    if (lookupError) {
      result.failed = 1;
      result.failures.push(`webhook lookup failed: ${lookupError.message}`);
      return result;
    }
    const fetchFn = deps.fetchFn ?? fetch;
    const body = JSON.stringify({ event, data: payload, sent_at: new Date().toISOString() });
    const eventId = typeof payload.event_id === "string" ? payload.event_id : null;
    const list = hooks ?? [];
    // Every active subscriber is attempted (no silent truncation);
    // bounded concurrency so a large subscriber list cannot fan out
    // into hundreds of simultaneous sockets.
    for (let i = 0; i < list.length; i += CONCURRENCY) {
      await Promise.allSettled(
        list.slice(i, i + CONCURRENCY).map(async (hook) => {
          result.attempted++;
          let status: string;
          // Same SSRF guard as the workflow webhook_post action:
          // https on a public host only, and redirects are never
          // followed into a private address (3xx = failed delivery).
          if (!isPublicHttpsUrl(hook.url)) {
            status = "failed_invalid_url";
          } else {
            const signature = crypto
              .createHmac("sha256", hook.secret)
              .update(body)
              .digest("hex");
            try {
              const res = await fetchFn(hook.url, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "X-YourBizz-Signature": signature,
                  "X-YourBizz-Event": event,
                  ...(eventId ? { "X-YourBizz-Event-Id": eventId } : {}),
                },
                body,
                signal: AbortSignal.timeout(5000),
                redirect: "manual",
              });
              status = res.ok ? "delivered" : `failed_${res.status}`;
            } catch {
              status = "failed_network";
            }
          }
          if (status === "delivered") result.delivered++;
          else {
            result.failed++;
            // Host only — webhook URLs often carry a secret path.
            let host = "webhook";
            try { host = new URL(hook.url).host; } catch { /* keep generic */ }
            result.failures.push(`${host}: ${status}`);
          }
          await svc.from("webhook_deliveries").insert({
            org_id: orgId, event, url: hook.url, status,
          }).then(() => undefined, () => undefined);
        })
      );
    }
  } catch (e) {
    result.failed++;
    result.failures.push(e instanceof Error ? e.message : "webhook delivery failed");
  }
  return result;
}
