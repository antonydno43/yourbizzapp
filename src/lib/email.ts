import { Resend } from "resend";
import { escapeHtml } from "@/lib/security";

export function isEmailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM_EMAIL;
}

/** One email attachment (Resend format). `content` is the raw file
 *  content (string, e.g. an .ics calendar file, or a Buffer); Resend
 *  base64-encodes it. `path` (hosted URL) is the alternative. */
export interface EmailAttachment {
  filename: string;
  content?: string | Buffer;
  path?: string;
  contentType?: string;
}

export async function sendEmail(input: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  attachments?: EmailAttachment[];
}): Promise<{ ok: boolean; providerId?: string; error?: string }> {
  if (!isEmailConfigured()) return { ok: false, error: "email_not_configured" };
  const attachments = (input.attachments ?? []).filter(
    (a) => a.filename && (a.content != null || a.path));
  const resend = new Resend(process.env.RESEND_API_KEY!);
  const { data, error } = await resend.emails.send({
    from: process.env.RESEND_FROM_EMAIL!,
    to: input.to,
    subject: input.subject,
    html: input.html,
    text: input.text,
    ...(attachments.length ? { attachments } : {}),
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, providerId: data?.id };
}

/** Branded wrapper. Title is escaped; bodyHtml must be built from escaped parts. */
export function emailShell(title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="font-family:Inter,Arial,sans-serif;background:#faf6ec;padding:24px">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e7dfd0">
<div style="font-size:20px;font-weight:800;color:#176b3a">YourBizz</div>
<h2 style="color:#0f172a;margin:16px 0 8px">${escapeHtml(title)}</h2>
<div style="color:#334155;line-height:1.6">${bodyHtml}</div>
<p style="color:#94a3b8;font-size:12px;margin-top:24px">Sent from YourBizz. Please do not reply to this automated message.</p>
</div></body></html>`;
}
