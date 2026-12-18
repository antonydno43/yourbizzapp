import { headers } from "next/headers";

/** Absolute base URL of this deployment for links that leave the app
 *  (embed snippets, QR codes, emails). NEXT_PUBLIC_APP_URL wins; otherwise
 *  derive it from the request host so embed/QR never render relative. */
export async function appBaseUrl(): Promise<string> {
  const envUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "");
  if (envUrl) return envUrl;
  try {
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
    const proto = h.get("x-forwarded-proto") ?? "https";
    if (host) return `${proto}://${host}`;
  } catch { /* fall through */ }
  return "";
}
