/**
 * Safe post-login redirect.
 *
 * Only an internal path is ever honoured. Absolute URLs, protocol-relative
 * URLs (//evil.example), backslash tricks and javascript: URIs all fall
 * back to /dashboard. This closes the open-redirect that used to exist in
 * /auth/callback, where the raw `next` query value was passed to
 * `new URL(next, origin)` — an absolute attacker URL would have been
 * honoured verbatim.
 */
export function safeRedirectPath(raw: string | null | undefined): string {
  if (!raw) return "/dashboard";
  if (!raw.startsWith("/")) return "/dashboard";
  if (raw.startsWith("//")) return "/dashboard";
  if (raw.includes("\\")) return "/dashboard";
  try {
    const parsed = new URL(raw, "http://localhost");
    if (parsed.protocol !== "http:") return "/dashboard";
    const path = parsed.pathname + parsed.search + parsed.hash;
    return path.startsWith("/") ? path : "/dashboard";
  } catch {
    return "/dashboard";
  }
}
