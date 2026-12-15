# YourBizz security

## Threats and controls

| Threat | Control |
| --- | --- |
| Cross-tenant data access | RLS on all 36 tables; org cookie honoured only for real memberships; storage paths prefixed with org id and policy-checked |
| Joining another workspace | Self-join policy requires an empty workspace + owner role; invites verified server-side (hash + email + expiry) |
| Spam bots / credential stuffing | Honeypot field + minimum fill time on signup/login/reset/public forms, per-IP rate limits, generic auth errors, optional Supabase CAPTCHA |
| Account enumeration | Identical responses whether or not an email exists (signup, magic link, reset) |
| Plan spoofing | Plan/amount read from the Razorpay order, never the browser; DB trigger blocks browser-side plan changes; payments ledger makes activation idempotent |
| Webhook forgery | Razorpay HMAC + Meta `X-Hub-Signature-256`, constant-time comparison, fail-closed when secrets are missing |
| Clickjacking / XSS surface | CSP, `frame-ancestors 'none'`, HSTS, nosniff, referrer/permissions policies; email HTML escaped; open-redirect-proof auth callback |
| Invite link leaks | 256-bit tokens stored only as SHA-256 hashes; resend rotates the token; 7-day expiry; revocation |
| Secret leakage | Service key server-only with actionable missing-key errors; no secrets logged; `.env*` git-ignored; only `NEXT_PUBLIC_` vars reach the browser |
| Tampering with history | Append-only `audit_events` (no update/delete policies for app users) |

## Verified, not just claimed

The migration was executed against a real Postgres instance (twice,
proving idempotency) with functional tests: workspace creation,
profile trigger, intruder self-join denied by RLS, intruder sees zero
rows of another tenant, browser-side plan upgrade blocked by trigger.
36 tables, 111 RLS policies.

## Operator checklist

- Rotate any credential that was ever pasted into chat, email or a
  ticket (GitHub tokens included) and use fresh, scoped tokens.
- Supabase Auth: password minimum 10 + letters/digits, leaked-password
  protection on, CAPTCHA on, SMTP pointed at Resend.
- Enable Supabase backups/PITR on a paid tier before charging customers;
  test a restore.
- Keep `SUPABASE_SECRET_KEY`, `RAZORPAY_KEY_SECRET`,
  `RAZORPAY_WEBHOOK_SECRET`, `RESEND_API_KEY`, `META_APP_SECRET` only
  in Vercel env vars — never in git, chat or screenshots.
