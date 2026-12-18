# YourBizz deployment & operations

## Go-live checklist

1. Supabase project created; core migration applied, then every later
   migration in filename order (all idempotent, safe to re-run).
2. Supabase Auth: Site URL + `/auth/callback` redirect URLs set;
   Resend SMTP configured; password policy 10+; CAPTCHA enabled.
3. Resend domain verified (SPF/DKIM); API key created.
4. Vercel: repo imported, env vars added (see README table), deployed.
5. `GET /api/health` shows `supabase`, `supabaseSecretKey`, `resend`,
   `appUrl` true (and `razorpay` once billing is configured).
6. Razorpay: keys added, webhook pointing at `/api/webhooks/razorpay`
   subscribed to `payment.captured`, `subscription.activated`,
   `subscription.charged`, `subscription.cancelled`,
   `subscription.halted` and `payment_link.paid` (subscriptions will
   not activate without the `subscription.*` events); KYC completed
   with /privacy /terms /refund.
7. Smoke test: sign up → confirm email → create workspace → invite a
   teammate → create a form and submit it logged-out → upgrade with a
   Razorpay test payment → plan flips and appears in payment history.
8. Custom domain connected in Vercel; update `NEXT_PUBLIC_APP_URL`,
   Supabase Site URL/redirects and webhook URLs to the domain.

## Migrations from here on

Never edit the applied core migration. Add a new timestamped file in
`supabase/migrations/` per change, additive only
(`add column if not exists`, new tables/policies), and keep code
schema-gated so a not-yet-applied migration degrades gracefully
instead of crashing.

## Operations

- **Backups**: enable Supabase daily backups/PITR (paid tier) before
  onboarding paying customers; test restore quarterly.
- **Monitoring**: watch Vercel function logs for webhook errors;
  `/api/health` for uptime checks. Add Sentry when traffic grows.
- **Email reputation**: keep Resend domain authentication green;
  monitor bounces before sending large campaigns.
- **Costs**: Supabase + Vercel + Resend free/low tiers cover early
  customers; Razorpay charges per transaction. Plan prices in
  `src/lib/plans.ts` are the lever — change them in one place.
