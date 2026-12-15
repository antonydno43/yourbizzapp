import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * Fire outbound webhooks for an org event. Payloads are signed with
 * HMAC-SHA256 (X-YourBizz-Signature) so receivers can verify them.
 * Best-effort: failures never break the user action that triggered it.
 */
export async function fireOutboundWebhooks(
  orgId: string,
  event: "lead.created" | "deal.won" | "invoice.paid" | "form.submitted",
  payload: Record<string, unknown>
): Promise<void> {
  try {
    const svc = await createServiceClient().catch(() => null);
    if (!svc) return;
    const { data: hooks } = await svc
      .from("outbound_webhooks")
      .select("url, secret")
      .eq("org_id", orgId)
      .eq("event", event)
      .eq("active", true)
      .limit(10);
    const body = JSON.stringify({ event, data: payload, sent_at: new Date().toISOString() });
    await Promise.allSettled(
      (hooks ?? []).map(async (hook) => {
        const signature = crypto
          .createHmac("sha256", hook.secret)
          .update(body)
          .digest("hex");
        let status = "sent";
        try {
          const res = await fetch(hook.url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-YourBizz-Signature": signature,
              "X-YourBizz-Event": event,
            },
            body,
            signal: AbortSignal.timeout(5000),
          });
          status = res.ok ? "delivered" : `failed_${res.status}`;
        } catch {
          status = "failed_network";
        }
        await svc.from("webhook_deliveries").insert({
          org_id: orgId, event, url: hook.url, status,
        }).then(() => undefined, () => undefined);
      })
    );
  } catch {
    /* best-effort */
  }
}
