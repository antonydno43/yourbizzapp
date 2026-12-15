import { NextResponse } from "next/server";
import { rateLimitRequest } from "@/lib/rate-limit";

/**
 * Client error reporting: browser errors land in Vercel function
 * logs (structured) so problems are visible before customers report
 * them. No personal data is accepted — message + path only, capped.
 */
export async function POST(request: Request) {
  if (!(await rateLimitRequest("client-error", 30, 10 * 60 * 1000))) {
    return NextResponse.json({ ok: false }, { status: 429 });
  }
  const body = (await request.json().catch(() => ({}))) as {
    message?: string;
    path?: string;
  };
  console.error(
    JSON.stringify({
      type: "client_error",
      message: String(body.message ?? "unknown").slice(0, 300),
      path: String(body.path ?? "").slice(0, 200),
      at: new Date().toISOString(),
    })
  );
  return NextResponse.json({ ok: true });
}
