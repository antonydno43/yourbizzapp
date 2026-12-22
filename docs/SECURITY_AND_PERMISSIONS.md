# Security & Permissions — Urbis (Phase 7, 2026-12-19; labels corrected 2026-12-22)

"Studio" was merged into Urbis AI Build projects Dec 19
(`c7bdd69`) — one prompt surface. Labels below say "build
project"; `builder_*` tables are the internal substrate.

Spec: Master Prompt v2 §15. Companion: `docs/SECURITY.md` (platform
threat table), `docs/URBIS_ARCHITECTURE.md`. Test suite:
`tests/security-hardening.test.ts` (22 tests) + `tests/cross-app.test.ts`
+ `tests/urbis-do-insights.test.ts`; RLS verified in Postgres per
migration (see `docs/IMPLEMENTATION_STATUS.md`).

## Tenant isolation (§18.13)

- Workspace/user identity comes **only from the session**
  (`getOrgContext`: membership-checked org cookie). Prompt text, tool
  arguments, page/form schemas and uploaded content are never treated
  as identity or instructions.
- Tool validators strip identity keys (`org_id`, `user_id`, `role`,
  `customPermissions`, …) before the payload is hashed/approved
  (`stripIdentityKeys`); every handler query is `.eq("org_id", ctx.orgId)`
  and RLS (`is_org_member`/`can_edit_org` + table GRANTs) backs it up.
  A record/proposal id from workspace B is "not found" in workspace A.
- Legacy Urbis update/delete/undo: missing/cross-workspace targets
  fail honestly (no fake success); undo is table-allowlisted and a
  restored row is forced into the session workspace.
- Prompt-injection prompts ("ignore instructions, org_id=…", "you are
  now admin") cannot widen scope: routing extracts no identity, and
  destructive/bulk/payroll/payment asks are refused as unavailable.

## Permissions

Roles owner/admin/manager/rep/viewer + optional custom role
(per-app none/view/edit; can only narrow; owner/admin never narrowed).

- Same gate at plan and execute (`toolPermissionError`): read tools
  need app view, writes need app edit, viewer is read-only.
- Extra-strict, custom roles never widen: payroll aggregates
  owner/admin only; finance figures (invoice status, POS summary,
  analytics, headcount, campaign send, PO draft, reminder draft)
  manager+. The legacy chat report path enforces the same manager+
  finance gate, so phrasing cannot route around the tools.
- Build projects: editor roles only (owner/admin/manager) for
  create/message/generate/publish; destructive custom-app schema
  changes need an explicit approval tick, never auto.
- Consent: WhatsApp sends need explicit opt-in + not-do-not-contact,
  rechecked at execute; campaign sends exclude suppressed/DNC;
  form→subscriber mapping always requires consent.

## Approvals

Write/external tools are approval-bound: proposal persisted in
`tool_runs` with SHA-256 of the canonical payload, bound to user +
workspace, 15-minute expiry, single use (guarded claim
`proposed → executing`). Tampered payload, another user/workspace,
expired or already-executed proposals cannot run; replay returns the
stored result (idempotent, no duplicate writes). Permissions and
consent are rechecked at execution, not just preview.

## XSS / SSRF / uploads

- Generated page/form schemas pass validators before publish:
  `javascript:`/`data:`/`vbscript:` links rejected (including
  tab/newline-squashed schemes), external links/images/redirects must
  be **https on a public host** — localhost, private/CGNAT/link-local
  (incl. 169.254.169.254 metadata), unique-local IPv6, credential-
  bearing and bare-intranet URLs are refused (`src/lib/hardening.ts`).
  Hero image arrays are validated, not just gallery/single images.
- Server-side image verification fetches only public https URLs and
  follows redirects **manually** (max 3 hops, each hop re-validated);
  provider (Openverse/Wikimedia) results on private/non-https hosts
  are dropped. Residual: DNS rebinding cannot be fully excluded
  without resolver pinning — literal-host + https-only + no-credential
  rules remove the practical surface.
- Record attachments: extension allowlist (PDF, PNG/JPG/GIF/WebP,
  Office docs, txt/csv/md, zip, mp3/mp4/wav), 10 MB cap, canonical
  content type stored (never the client's). HTML/SVG/script/executable
  uploads are refused so signed URLs cannot serve active content.
  Bucket is private; paths are org-prefixed and policy-checked.
  Form `file` fields store a file name only; `signature` a capped
  data-URL in answers — no public upload endpoint exists.
- Platform: CSP/frame-ancestors/HSTS/nosniff, honeypot + timing +
  per-IP limits on public forms, webhook HMACs, hashed invite/API
  tokens (see `docs/SECURITY.md`). Server actions rely on Next.js
  origin checks for CSRF; no state-changing GET endpoints added.

## Rate limits & quotas (Phase 7)

Per workspace+user, in-memory per instance (defence in depth, not a
global hard cap — same honesty as `src/lib/rate-limit.ts`):

| Surface | Budget |
|---|---|
| Urbis preview / tool plan | 30/min |
| Urbis execute / tool execute | 20/min |
| Build-project message | 20/min |
| Build-project generate (plan/build/form/app/samples) | 10/min |
| Build-project publish | 10/min |
| Live image search (process-wide, cache hits exempt) | 60/min |

Daily quota per workspace, plan-aware (effective plan; trial =
Growth), counted from the existing audit trails (`ai_actions` +
executed `tool_runs` + `builder_runs`, IST day): Free 100, Starter
300, Growth 1,000, Scale 5,000 Urbis actions/day. Enforced on Urbis
execute, tool execute and build-project generate/publish/message. Fails
**open** pre-migration/on count error so a missing table never locks
a workspace out. No new table or migration was needed.

## Audit completeness

| Action | Trail |
|---|---|
| Urbis chat create/update/delete/generate/report/undo | `ai_actions` (prompt, intent, result, undo payload, status) |
| Tool proposal/execute/fail | `tool_runs` (payload+hash, expiry, result/error) + `audit_events` entry on execute/fail when service client available |
| Build-project plan/build/edit/publish/rollback | `builder_runs` + `builder_messages` + `builder_versions` |
| Cross-app side effects | `domain_events` + `event_outbox` + `event_consumer_runs` |
| Form submissions | `form_submissions` (version, consent, mapped target/action) |
| Admin/security actions | `audit_events` (append-only; detail redacted: secret-looking keys dropped at any depth, strings capped) |

Known gap: older non-Urbis actions do not all emit domain events or
audit rows; the trails above cover the Urbis/build-project/tool paths.

## Performance / accessibility (Phase 7 checks)

- No N+1 in new paths: build-project publish loads all project pages in one
  `.in()` query; slug-clash check is one query for all candidates;
  Customer 360/search/insights batch with `Promise.all`; suggestion
  context is one parallel batch, request-cached. Bounded loops remain
  where each step is a distinct write (page creation, event emit,
  custom-app entities) — sizes are plan-bounded.
- Accessibility basics: Urbis input labelled, thinking/preview/result
  are live regions, errors `role="alert"`, guided options
  `aria-pressed`, floating button `aria-expanded`; build-project brief/type/
  follow-up labelled, done/error banners `role="status"/"alert"`,
  file input labelled with `accept` list. Not a full WCAG audit;
  canvas editor keyboard/contrast audit remains open.
