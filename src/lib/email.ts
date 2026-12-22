import { Resend } from "resend";
import { escapeHtml } from "./security.ts";

export function isEmailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM_EMAIL;
}

/**
 * Sender identity for one email: the display name customers see in
 * their inbox and where their reply goes.
 *
 * Ram's rule (Dec 22 2026): mail that originates from a page / form /
 * flow must show the WEBSITE / BUSINESS name — never the raw workspace
 * name, slug or a test-workspace name — and replies must land with the
 * owner/business, not a no-reply platform address. Every send path
 * resolves ONE identity through resolveSenderIdentity (pure, below) or
 * loadSenderIdentity (src/lib/email-identity.ts, DB-backed) and passes
 * it as `sender`; there are no per-caller from/reply-to hacks.
 */
export interface SenderIdentity {
  /** Display name for the From header + email shell brand. */
  name?: string | null;
  /** Reply-To address (owner/business inbox, or the customer on
   *  owner-alert mail so the owner can reply straight to them). */
  replyTo?: string | null;
}

export interface SenderIdentityCandidates {
  /** Title of the page the mail originated from (website name). */
  pageTitle?: string | null;
  /** Explicit business name from the brief/flow, when known. */
  businessName?: string | null;
  /** organizations.custom_brand_name (white-label business name). */
  brandName?: string | null;
  /** organizations.name — the workspace name; last business fallback. */
  orgName?: string | null;
  /** web_forms.name — only used when it is not a generic form label. */
  formName?: string | null;
  /** Explicit reply-to chosen by the caller (e.g. the customer on an
   *  owner alert). Wins over every inbox below. */
  replyTo?: string | null;
  /** Business/support inbox from org settings, when configured. */
  businessEmail?: string | null;
  /** Form notify_email — the inbox the owner chose for this form. */
  notifyEmail?: string | null;
  /** Workspace owner/admin profile email. */
  ownerEmail?: string | null;
}

const GENERIC_PAGE_WORDS = new Set([
  "home", "homepage", "about", "about us", "contact", "contact us",
  "services", "service", "pricing", "prices", "menu", "gallery",
  "reviews", "testimonials", "faq", "faqs", "shop", "store", "book",
  "booking", "order", "orders", "enquiry", "enquire", "welcome",
  "official website", "website", "blog", "products", "portfolio",
  "team", "careers", "support", "help",
]);

/** Strip header-breaking characters and collapse whitespace. */
export function cleanSenderName(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\r\n<>"]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
}

/** "charan-coco" / "charan_coco" — a raw slug, not a display name. */
function isSlugLike(name: string): boolean {
  return /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(name);
}

function humanizeSlug(name: string): string {
  return name.split(/[-_]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/**
 * A name that must never be shown to a customer as the sender:
 * empty, generic ("My Workspace", "Untitled"), or a test/demo
 * workspace label ("charan test", "demo workspace"). A real business
 * that merely contains the word ("Test Kitchen") is kept — only a
 * trailing/standalone test marker disqualifies.
 */
export function isUnusableSenderName(raw: unknown): boolean {
  const name = cleanSenderName(raw);
  if (!name) return true;
  const lower = name.toLowerCase();
  if (["workspace", "my workspace", "untitled", "test", "demo",
       "sample", "yourbizz", "your business", "the business",
       "our team", "us"].includes(lower)) return true;
  if (/\b(test|demo|sample|workspace)$/.test(lower)) return true;
  if (/^(test|demo|sample|untitled)\b/.test(lower) &&
      lower.split(/\s+/).length <= 2 &&
      /\b(workspace|account|site|page|form|shop|store|business|company)\b/.test(lower))
    return true;
  return false;
}

/**
 * Business name inside a page title. Generated sites title subpages
 * "About — Charan Coco" / "Pricing at Charan Coco" and the home page
 * with the business name itself (sometimes "Charan Coco — tagline").
 * Generic page words are dropped; the business segment wins.
 */
export function businessNameFromPageTitle(raw: unknown): string {
  let title = cleanSenderName(raw);
  if (!title) return "";
  title = title.replace(/^welcome to\s+/i, "")
    .replace(/\s+official website$/i, "").trim();
  const parts = title.split(/\s*(?:—|–|\||·| - )\s*/)
    .map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) {
    const first = parts[0];
    const rest = parts.slice(1).join(" — ");
    if (GENERIC_PAGE_WORDS.has(first.toLowerCase())) title = rest;
    else title = first;
  }
  // "Pricing at Charan Coco" / "Contact Charan Coco" style titles.
  const atMatch = title.match(
    /^(?:pricing|menu|services|about|contact|book|order|gallery|reviews)\s+(?:at|with|from)\s+(.+)$/i);
  if (atMatch) title = atMatch[1].trim();
  if (GENERIC_PAGE_WORDS.has(title.toLowerCase())) return "";
  return cleanSenderName(title);
}

function usableName(raw: unknown): string {
  const name = cleanSenderName(raw);
  if (!name || isUnusableSenderName(name)) return "";
  // A raw slug is never shown as-is; a humanized slug is only ever a
  // last resort, handled by the caller after real names fail.
  if (isSlugLike(name)) return "";
  return name;
}

function usableEmail(raw: unknown): string {
  const email = String(raw ?? "").trim().toLowerCase();
  return /^[^\s@<>()"]+@[^\s@<>()"]+\.[^\s@<>()"]+$/.test(email)
    ? email.slice(0, 160) : "";
}

/**
 * The one precedence rule for sender identity:
 *   page/website title > explicit business name > white-label brand
 *   name > org (workspace) name > non-generic form name > YourBizz.
 * Slug-like and test/workspace names are skipped at every level; if
 * the only candidate left is a slug it is humanized, never raw.
 * Reply-to: explicit > business inbox > form notify inbox > owner.
 */
export function resolveSenderIdentity(
  candidates: SenderIdentityCandidates,
): { name: string; replyTo: string | null } {
  const pageBusiness = businessNameFromPageTitle(candidates.pageTitle);
  const formName = usableName(candidates.formName);
  const genericForm = /\b(form|enquiry|inquiry|contact us|lead|signup|sign up|newsletter|feedback|survey|booking form)\b/i
    .test(formName);
  const name =
    usableName(pageBusiness) ||
    usableName(candidates.businessName) ||
    usableName(candidates.brandName) ||
    usableName(candidates.orgName) ||
    (genericForm ? "" : formName) ||
    (() => {
      for (const raw of [candidates.pageTitle, candidates.businessName,
                         candidates.brandName, candidates.orgName,
                         candidates.formName]) {
        const cleaned = cleanSenderName(raw);
        if (cleaned && isSlugLike(cleaned) &&
            !isUnusableSenderName(humanizeSlug(cleaned)))
          return humanizeSlug(cleaned);
      }
      return "YourBizz";
    })();
  const replyTo =
    usableEmail(candidates.replyTo) ||
    usableEmail(candidates.businessEmail) ||
    usableEmail(candidates.notifyEmail) ||
    usableEmail(candidates.ownerEmail) ||
    "";
  return { name, replyTo: replyTo || null };
}

/**
 * From header: keep the verified sending address from
 * RESEND_FROM_EMAIL (bare address or "Name <address>") and replace
 * only the display name with the resolved business name.
 */
export function formatFromHeader(
  senderName: string | null | undefined,
  envFrom: string,
): string {
  const match = String(envFrom ?? "").match(/<([^<>\s]+@[^<>\s]+)>/);
  const address = match ? match[1]
    : String(envFrom ?? "").trim().split(/\s+/).pop() ?? "";
  const name = cleanSenderName(senderName);
  if (!name) return envFrom;
  return `"${name}" <${address}>`;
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

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  attachments?: EmailAttachment[];
  /** Resolved sender identity (see resolveSenderIdentity /
   *  loadSenderIdentity). Omit only for platform mail to the owner
   *  (invites, dunning, onboarding) which stays YourBizz-branded. */
  sender?: SenderIdentity | null;
}

/** Pure payload builder so tests can assert from/reply-to exactly as
 *  Resend will receive them, without a network send. */
export function buildSendPayload(input: SendEmailInput, envFrom: string) {
  const attachments = (input.attachments ?? []).filter(
    (a) => a.filename && (a.content != null || a.path));
  const replyTo = usableEmail(input.sender?.replyTo);
  return {
    from: formatFromHeader(input.sender?.name, envFrom),
    to: input.to,
    subject: input.subject,
    html: input.html,
    text: input.text,
    ...(replyTo ? { replyTo } : {}),
    ...(attachments.length ? { attachments } : {}),
  };
}

export async function sendEmail(input: SendEmailInput): Promise<{
  ok: boolean; providerId?: string; error?: string;
}> {
  if (!isEmailConfigured()) return { ok: false, error: "email_not_configured" };
  const resend = new Resend(process.env.RESEND_API_KEY!);
  const { data, error } = await resend.emails.send(
    buildSendPayload(input, process.env.RESEND_FROM_EMAIL!));
  if (error) return { ok: false, error: error.message };
  return { ok: true, providerId: data?.id };
}

/**
 * Branded wrapper. Title is escaped; bodyHtml must be built from
 * escaped parts. When a sender identity is passed the shell brands
 * as that business ("Sent by <business> via YourBizz") instead of
 * YourBizz, and the do-not-reply line is dropped when a reply-to
 * inbox exists. Platform mail (no sender) keeps the YourBizz shell.
 */
export function emailShell(
  title: string,
  bodyHtml: string,
  sender?: SenderIdentity | null,
): string {
  const brand = cleanSenderName(sender?.name) || "YourBizz";
  const hasReplyTo = !!usableEmail(sender?.replyTo);
  const footer = brand === "YourBizz"
    ? "Sent from YourBizz. Please do not reply to this automated message."
    : `Sent by ${escapeHtml(brand)} via YourBizz.` +
      (hasReplyTo ? " Reply to this email to reach us directly."
                  : " Please do not reply to this automated message.");
  return `<!doctype html><html><body style="font-family:Inter,Arial,sans-serif;background:#faf6ec;padding:24px">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e7dfd0">
<div style="font-size:20px;font-weight:800;color:#176b3a">${escapeHtml(brand)}</div>
<h2 style="color:#0f172a;margin:16px 0 8px">${escapeHtml(title)}</h2>
<div style="color:#334155;line-height:1.6">${bodyHtml}</div>
<p style="color:#94a3b8;font-size:12px;margin-top:24px">${footer}</p>
</div></body></html>`;
}
