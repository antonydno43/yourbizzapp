import { NextResponse } from "next/server";

/**
 * Deploy health check: confirms the app is up and which integrations
 * are configured (booleans only — never secret values). Open
 * /api/health after deploying to Vercel to verify your env vars.
 */
export async function GET() {
  const configured = {
    supabase: Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    ),
    supabaseSecretKey: Boolean(process.env.SUPABASE_SECRET_KEY),
    resend: Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL),
    razorpay: Boolean(
      process.env.RAZORPAY_KEY_ID &&
        process.env.RAZORPAY_KEY_SECRET &&
        process.env.RAZORPAY_WEBHOOK_SECRET
    ),
    whatsapp: Boolean(
      process.env.WHATSAPP_TOKEN &&
        process.env.WHATSAPP_PHONE_NUMBER_ID &&
        process.env.WHATSAPP_VERIFY_TOKEN &&
        process.env.META_APP_SECRET
    ),
    appUrl: Boolean(process.env.NEXT_PUBLIC_APP_URL),
  };
  return NextResponse.json(
    { status: "ok", app: "yourbizz", configured },
    { headers: { "Cache-Control": "no-store" } }
  );
}
