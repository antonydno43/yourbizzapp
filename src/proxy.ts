import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeRedirectPath } from "@/lib/redirect";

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
  return response;
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
