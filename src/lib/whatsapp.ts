/**
 * WhatsApp Cloud API adapter (Meta).
 * Requires WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_API_VERSION.
 * When unset, sending is skipped gracefully and the message stays 'queued'
 * in whatsapp_messages so nothing is lost — configure and resend later.
 */

export function isWhatsAppConfigured(): boolean {
  return !!process.env.WHATSAPP_TOKEN && !!process.env.WHATSAPP_PHONE_NUMBER_ID;
}

/** Number of {{n}} body placeholders a Meta template declares. */
export function templatePlaceholderCount(body: string): number {
  const found = [...body.matchAll(/\{\{(\d+)\}\}/g)]
    .map((m) => Number(m[1]));
  return found.length ? Math.max(...found) : 0;
}

/**
 * Resolve template body parameters for one recipient. Supplied
 * values may use {{first_name}} / {{name}} / {{phone}} merge tags;
 * an unsupplied {{1}} defaults to the recipient's first name (the
 * near-universal greeting slot). Returns null when a placeholder
 * would go to Meta empty — Meta rejects those, so fail honestly
 * before sending instead.
 */
export function resolveTemplateParams(input: {
  body: string;
  values?: string[];
  record?: { first_name?: unknown; name?: unknown; phone?: unknown };
}): string[] | null {
  const count = templatePlaceholderCount(input.body);
  const first = String(input.record?.first_name ??
    String(input.record?.name ?? "").split(/\s+/)[0] ?? "").trim();
  const params: string[] = [];
  for (let i = 0; i < count; i++) {
    let v = (input.values?.[i] ?? "")
      .replace(/\{\{first_name\}\}/gi, first)
      .replace(/\{\{name\}\}/gi,
        String(input.record?.name ?? first).trim())
      .replace(/\{\{phone\}\}/gi, String(input.record?.phone ?? ""))
      .trim();
    if (!v && i === 0) v = first;
    if (!v) return null;
    params.push(v.slice(0, 500));
  }
  return params;
}

/** Meta Cloud API payload — pure, so parameter shape is testable. */
export function buildWhatsAppPayload(input: {
  to: string; body: string; templateName?: string;
  templateParams?: string[]; templateLanguage?: string;
}): Record<string, unknown> {
  if (!input.templateName)
    return {
      messaging_product: "whatsapp", to: input.to, type: "text",
      text: { preview_url: false, body: input.body },
    };
  const params = (input.templateParams ?? []).filter((v) => v.trim());
  return {
    messaging_product: "whatsapp", to: input.to, type: "template",
    template: {
      name: input.templateName,
      language: { code: input.templateLanguage || "en_US" },
      ...(params.length
        ? { components: [{
            type: "body",
            parameters: params.map((text) => ({ type: "text", text })),
          }] }
        : {}),
    },
  };
}

export async function sendWhatsApp(input: {
  to: string; // E.164, e.g. 919876543210
  body: string;
  templateName?: string;
  templateParams?: string[];
  templateLanguage?: string;
}): Promise<{ ok: boolean; providerId?: string; error?: string }> {
  if (!isWhatsAppConfigured()) return { ok: false, error: "whatsapp_not_configured" };
  const version = process.env.WHATSAPP_API_VERSION ?? "v21.0";
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID!;
  const payload = buildWhatsAppPayload(input);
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
