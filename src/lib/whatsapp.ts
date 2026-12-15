/**
 * WhatsApp Cloud API adapter (Meta).
 * Requires WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_API_VERSION.
 * When unset, sending is skipped gracefully and the message stays 'queued'
 * in whatsapp_messages so nothing is lost — configure and resend later.
 */

export function isWhatsAppConfigured(): boolean {
  return !!process.env.WHATSAPP_TOKEN && !!process.env.WHATSAPP_PHONE_NUMBER_ID;
}

export async function sendWhatsApp(input: {
  to: string; // E.164, e.g. 919876543210
  body: string;
  templateName?: string;
}): Promise<{ ok: boolean; providerId?: string; error?: string }> {
  if (!isWhatsAppConfigured()) return { ok: false, error: "whatsapp_not_configured" };
  const version = process.env.WHATSAPP_API_VERSION ?? "v21.0";
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID!;
  const payload = input.templateName
    ? {
        messaging_product: "whatsapp",
        to: input.to,
        type: "template",
        template: { name: input.templateName, language: { code: "en_US" } },
      }
    : {
        messaging_product: "whatsapp",
        to: input.to,
        type: "text",
        text: { preview_url: false, body: input.body },
      };
  const res = await fetch(
    `https://graph.facebook.com/${version}/${phoneId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_TOKEN!}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: (json as { error?: { message?: string } }).error?.message ?? `HTTP ${res.status}` };
  }
  const id = (json as { messages?: { id: string }[] }).messages?.[0]?.id;
  return { ok: true, providerId: id };
}

/** Normalize an Indian/international phone to E.164 digits. */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  return digits;
}
