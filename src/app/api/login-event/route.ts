import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { rateLimitRequest } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/** Records one login event per browser session (client pings once). */
export async function POST() {
  if (!(await rateLimitRequest("login-event", 10, 60 * 1000))) {
    return NextResponse.json({ ok: false }, { status: 429 });
  }
  const org = await getOrgContext().catch(() => null);
  if (!org) return NextResponse.json({ ok: false }, { status: 401 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  await supabase.from("login_events").insert({
    org_id: org.orgId,
    profile_id: org.userId,
    email: user?.email ?? null,
  }).then(() => undefined, () => undefined);
  return NextResponse.json({ ok: true });
}
