import { escapeHtml } from "@/lib/security";
import { emailShell, type SenderIdentity } from "@/lib/email";

export interface CampaignBlock {
  type: "heading" | "text" | "button" | "divider" | "image";
  text?: string; url?: string;
}

export function blocksToHtml(blocks: CampaignBlock[], businessName: string, sender?: SenderIdentity): string {
  const parts = blocks.map((b) => {
    if (b.type === "heading") return `<h2 style="color:#1e1b4b">${escapeHtml(b.text ?? "")}</h2>`;
    if (b.type === "button") return `<p><a href="${escapeHtml(b.url ?? "#")}" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 24px;border-radius:12px;text-decoration:none;font-weight:600">${escapeHtml(b.text ?? "Click here")}</a></p>`;
    if (b.type === "divider") return `<hr style="border:0;border-top:1px solid #e2e8f0;margin:24px 0"/>`;
    if (b.type === "image" && b.url) return `<img src="${escapeHtml(b.url)}" alt="" style="max-width:100%;border-radius:12px"/>`;
    return `<p>${escapeHtml(b.text ?? "").replace(/\n/g, "<br/>")}</p>`;
  });
  return emailShell(businessName, parts.join("\n"), sender);
}

