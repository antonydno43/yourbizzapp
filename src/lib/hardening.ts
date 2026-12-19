/**
 * Phase 7 hardening — pure, dependency-free security decisions shared
 * by server actions and tests (spec §15): SSRF-safe URL checks for
 * anything the server fetches or a generated schema points at, upload
 * allowlisting, per-workspace daily Urbis quotas (plan-aware), rate
 * limit budgets, and audit-detail redaction.
 *
 * Tenant isolation itself is structural (session org + RLS + approval
 * binding); nothing here trusts prompt/page/form content as identity.
 */
import type { PlanId } from "./plans.ts";

/* ---------------- SSRF-safe public URL check ---------------- */

function isPrivateIpv4(host: string): boolean | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return true;
  return (
    a === 0 || a === 10 || a === 127 || // this-host, private, loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT shared space
    (a === 169 && b === 254) || // link-local incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast / reserved
  );
}

function isPrivateIpv6(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "::1" || h === "::") return true;
  if (/^fe[89ab]/.test(h)) return true; // link-local fe80::/10
  if (/^f[cd]/.test(h)) return true; // unique-local fc00::/7
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]) ?? true;
  return false;
}

/**
 * True only for an https URL on a public host with no embedded
 * credentials. This is the gate for every URL the server fetches
 * (image verification) and for image/redirect URLs stored in
 * generated page/form schemas. DNS rebinding to a private address
 * cannot be fully excluded without resolver pinning — the host
 * literal checks + https-only + no-credential rules remove the
 * practical SSRF surface (metadata endpoints, localhost, LAN).
 */
export function isPublicHttpsUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost")) return false;
  if (/\.(local|internal|intranet|lan|home|corp)$/.test(host)) return false;
  if (!host.includes(".") && !host.includes(":")) return false; // bare intranet name
  const v4 = isPrivateIpv4(host);
  if (v4 !== null) return !v4;
  if (host.includes(":")) return !isPrivateIpv6(host);
  return true;
}

/** Reason a stored link/image URL is unsafe, or null when acceptable. */
export function unsafeUrlReason(raw: string): string | null {
  const h = String(raw ?? "").trim();
  // Browsers strip tabs/newlines inside schemes ("java\tscript:").
  const squashed = h.replace(/[\u0000-\u0020]/g, "");
  if (/^(javascript|data|vbscript|file|blob):/i.test(squashed))
    return "unsafe link scheme";
  if (/^https?:\/\//i.test(h) && !isPublicHttpsUrl(h))
    return "URL must be https on a public host (no private/local addresses)";
  return null;
}

/* ---------------- Upload allowlist ---------------- */

/** Extension → canonical content type we store (never the client's). */
const UPLOAD_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp",
  txt: "text/plain", csv: "text/csv", md: "text/markdown",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  mp3: "audio/mpeg", mp4: "video/mp4", wav: "audio/wav",
};

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function uploadCheck(input: {
  name: string;
  size: number;
}): { ok: true; contentType: string; extension: string } | { ok: false; error: string } {
  if (!input.size || input.size < 0) return { ok: false, error: "Choose a file to upload." };
  if (input.size > MAX_UPLOAD_BYTES)
    return { ok: false, error: "Files must be 10 MB or smaller." };
  const base = String(input.name ?? "").split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  const contentType = UPLOAD_TYPES[extension];
  if (!contentType)
    return {
      ok: false,
      error:
        "That file type is not allowed. Attach a PDF, image (PNG/JPG/GIF/WebP), " +
        "document, spreadsheet, presentation, text/CSV, ZIP, MP3/MP4/WAV file. " +
        "HTML, SVG and script/executable files are blocked for safety.",
    };
  return { ok: true, contentType, extension };
}

/* ---------------- Quotas + rate budgets ---------------- */

/**
 * Daily Urbis actions per workspace (executed chat actions + executed
 * tool runs + Studio builder runs), by effective plan. Generous for
 * real use; the point is bounding runaway loops/abuse, not metering
 * normal work. Trial workspaces get Growth limits (effective plan).
 */
export const URBIS_DAILY_LIMITS: Record<PlanId, number> = {
  free: 100,
  starter: 300,
  growth: 1000,
  scale: 5000,
};

export function quotaDecision(
  plan: PlanId,
  usedToday: number
): { allowed: boolean; limit: number; used: number; message?: string } {
  const limit = URBIS_DAILY_LIMITS[plan] ?? URBIS_DAILY_LIMITS.free;
  if (usedToday < limit) return { allowed: true, limit, used: usedToday };
  return {
    allowed: false,
    limit,
    used: usedToday,
    message:
      `This workspace has used its ${limit} Urbis actions for today ` +
      `(${plan} plan). It resets at midnight IST — upgrade the plan for a higher daily limit.`,
  };
}

/** Start of today in Asia/Kolkata as an ISO instant (quota day). */
export function istDayStartIso(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const day = ist.toISOString().slice(0, 10);
  return new Date(`${day}T00:00:00+05:30`).toISOString();
}

/**
 * Per-user+workspace rate budgets (in-memory, per instance — defence
 * in depth with quotas; see rate-limit.ts honesty note). Windows are
 * one minute unless stated.
 */
export const RATE_BUDGETS = {
  urbisPreview: { limit: 30, windowMs: 60_000 },
  urbisExecute: { limit: 20, windowMs: 60_000 },
  toolPlan: { limit: 30, windowMs: 60_000 },
  toolExecute: { limit: 20, windowMs: 60_000 },
  studioMessage: { limit: 20, windowMs: 60_000 },
  studioGenerate: { limit: 10, windowMs: 60_000 },
  studioPublish: { limit: 10, windowMs: 60_000 },
  /** Process-wide live image searches (provider courtesy + cost). */
  imageSearch: { limit: 60, windowMs: 60_000 },
} as const;

export const RATE_LIMIT_MESSAGE =
  "Too many requests in a short time — wait a minute and try again.";

/* ---------------- Audit redaction ---------------- */

const SECRET_KEY =
  /(password|passwd|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key|otp|pin$)/i;

/**
 * Audit details must never carry secrets or unbounded personal data:
 * secret-looking keys are dropped at any depth, long strings capped,
 * arrays/objects depth- and breadth-capped.
 */
export function redactAuditDetail(value: unknown, depth = 0): unknown {
  if (typeof value === "string")
    return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (value == null || typeof value !== "object") return value;
  if (depth >= 3) return "[truncated]";
  if (Array.isArray(value))
    return value.slice(0, 20).map((v) => redactAuditDetail(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
    if (SECRET_KEY.test(k)) continue;
    out[k] = redactAuditDetail(v, depth + 1);
  }
  return out;
}
