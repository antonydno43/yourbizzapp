import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/** Fresh Supabase client per request (Server Components / Actions / Routes). */
export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Server Component context — cookies are read-only, safe to ignore.
          }
        },
      },
    }
  );
}

/**
 * Service-role client for privileged server-side work only
 * (webhooks, cron jobs, system automations).
 * NEVER import this into client components.
 */
export async function createServiceClient() {
  const { createClient: createSupabaseClient } = await import(
    "@supabase/supabase-js"
  );
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) {
    // Fail with an actionable message instead of supabase-js's generic
    // "supabaseKey is required", so Vercel logs point at the missing env var.
    throw new Error(
      "SUPABASE_SECRET_KEY is not set. Add it in Vercel → Project → Settings → Environment Variables, then redeploy."
    );
  }
  return createSupabaseClient(url, secret, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
