import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeRedirectPath } from "@/lib/redirect";
import {
  effectivePlanId, gatedAppForPath, planAllowsApp, planById,
  PLAN_APP_MIN_PLAN,
} from "@/lib/plans";

/**
 * Session refresh + route protection (Next.js 16 proxy convention).
 * Refreshes the Supabase auth cookie on every page request so users
 * stay signed in, sends signed-out visitors away from the app, and
 * sends signed-in users away from the login/signup pages.
 * If Supabase env vars are not set yet, pages still render (the
 * landing page must never crash on a fresh deploy).
 */
export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const path = request.nextUrl.pathname;
  const isAppRoute = path.startsWith("/dashboard") || path.startsWith("/onboarding");
  if (!url || !key) {
    // Fresh deploy before env vars are set: public pages render, app
    // routes bounce to login instead of crashing on a missing client.
    if (isAppRoute) { const u = new URL("/login", request.url); u.searchParams.set("next", path + request.nextUrl.search); return NextResponse.redirect(u); }
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isAuthRoute = path === "/login" || path === "/signup";

  if (!user && isAppRoute) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", path + request.nextUrl.search);
    return NextResponse.redirect(loginUrl);
  }
  if (user && isAuthRoute) {
    const next = safeRedirectPath(request.nextUrl.searchParams.get("next"));
    return NextResponse.redirect(new URL(next, request.url));
  }

  // Per-plan app gating (P0 §2.11): apps advertised as Starter+/
  // Growth+ are route-blocked for lower plans (trial = Growth, so
  // nothing locks during trial). Only gated paths pay the extra
  // membership query. Fail open on query error — a transient DB
  // problem must not lock a paying workspace out of its apps; the
  // sidebar still hides gated apps and Billing explains the gate.
  const gatedApp = user ? gatedAppForPath(path) : null;
  if (user && gatedApp) {
    try {
      const { data: memberships } = await supabase
        .from("organization_members")
        .select("organizations!inner(id, plan, trial_ends_at)")
        .eq("profile_id", user.id)
        .order("created_at", { ascending: false });
      const rows = ((memberships ?? []) as unknown as {
        organizations: { id: string; plan: string; trial_ends_at: string | null };
      }[]).filter((m) => !!m.organizations);
      const activeId = request.cookies.get("yourbizz_org_id")?.value;
      const picked =
        rows.find((m) => m.organizations.id === activeId) ?? rows[0];
      if (picked) {
        const effective = effectivePlanId(
          picked.organizations.plan,
          picked.organizations.trial_ends_at
        );
        if (!planAllowsApp(effective, gatedApp)) {
          const billing = new URL("/dashboard/billing", request.url);
          billing.searchParams.set(
            "error",
            `The ${gatedApp} app is included from the ${planById(PLAN_APP_MIN_PLAN[gatedApp]).name} plan. Your workspace is on ${planById(effective).name} — upgrade here to open it. Your existing data is untouched.`
          );
          return NextResponse.redirect(billing);
        }
      }
    } catch {
      /* fail open, see above */
    }
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
