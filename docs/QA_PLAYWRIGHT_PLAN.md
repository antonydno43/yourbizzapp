# QA Playwright plan (Phase 9)

## Status: NOT RUN

No Playwright scenario in this document has been executed. Nothing
here is a result; it is the plan to execute once the dependency is
approved and installed.

Feasibility check, 2026-12-23 (branch `master-programme`):

- `@playwright/test` is **not** in `package.json` (dependencies or
  devDependencies) and **not** present in `node_modules/`
  (`node_modules/@playwright` absent, no `playwright` binary in
  `node_modules/.bin`).
- No downloaded browsers: `~/.cache/ms-playwright` does not exist.
- No system browser on PATH either (`chromium`, `chromium-browser`,
  `google-chrome`, `firefox` all absent).

Per Phase 9 instructions, heavy dependencies were **not** installed
for this pass. Installing means: the `@playwright/test` devDependency
plus a browser download (`playwright install chromium`, ~150 MB+)
plus OS libraries on CI. That needs an explicit go-ahead.

What *was* executed instead: `tests/phase9-acceptance.test.ts`
(node:test, fake DB + pure cores + source contracts). It proves the
decision logic and service behaviour, **not** rendered layout, live
RLS, live email, or Razorpay. Those gaps are exactly what the
scenarios below exist to close.

## Setup (when approved)

1. `npm i -D @playwright/test && npx playwright install --with-deps chromium`
   (Chromium only first; add WebKit/Firefox only if a bug class
   demands it — each engine multiplies CI time and flake surface).
2. Add a **separate** script, never folded into the unit `test`
   script: `"test:e2e": "playwright test"`, config at
   `playwright.config.ts`, specs under `e2e/` (not `tests/`, so the
   orphan check in `tests/phase9-acceptance.test.ts` stays a unit
   wiring check).
3. Run against a local dev server or a Vercel preview with a
   **dedicated seeded test workspace** (never a real customer
   workspace, never production data). Seed via Supabase service role
   in a global setup; tear down by deleting the test org.
4. Auth once via `storageState`: sign in as the test owner in global
   setup, reuse the session; separate storage states for the
   viewer-role and second-workspace users used by isolation specs.
5. Env needed (test-only values, set in CI secrets, never committed):
   base URL, test owner/viewer/second-workspace credentials,
   Supabase URL + service key for seeding/asserting DB rows.
   Razorpay/Resend stay in test mode or stubbed — a spec must never
   send real email or take a real payment.
6. Artifacts on failure only: trace, screenshot, video. Retries: 1
   in CI, 0 locally; a spec that needs the retry to pass is filed as
   flaky, not silently accepted. No fixed `waitForTimeout` sleeps —
   wait on locators/network responses.

## Scenarios

### A. Auth + shell smoke
- Sign up → create workspace → land on dashboard; sign out → sign in.
- Wrong password shows an error and stays signed out (no fake success).
- Every app in the sidebar opens without a 500/error boundary;
  console has no errors on dashboard, CRM, Books, Pages, Forms.

### B. Lead → payment lifecycle (the money path, end to end)
1. Public enquiry form on a published page → lead appears in CRM
   with source/attribution; duplicate submission updates, not dupes.
2. Qualify lead → convert → create deal → move stages.
3. Quote with line items + discount → send → customer accepts via
   public link → invoice created with computed GST total (assert the
   exact paise total, not just "invoice exists").
4. Record part payment (deal stays open) → record balance (invoice
   paid, deal Closed Won, lifecycle trace shows every step done).
5. Re-accepting / re-converting creates no duplicate invoice.

### C. Cross-app workflow
- Enquiry → CRM lead → follow-up task created → Desk ticket from a
  support form → automation on `lead.created`/`invoice.paid` fires
  (assert the workflow run row + visible effect, e.g. task/email log
  in test mode) → analytics reflects the page view + submission.
- Form mapped store-only creates **no** lead/ticket; consent-required
  form without consent creates nothing and says so.
- Embedded form in a Pages site submits into the same Forms record;
  editing it in Forms reflects in Pages and vice versa.

### D. Builder continuation (Urbis/Pages)
- 20 varied prompts (salon, cafe, clinic, tuition, plumber, …):
  each creates a site in Pages, opens the project, no template
  collapse (assert distinct headings/sections per prompt), junk
  prompt (`asdf`) creates nothing and explains.
- 10 sequential follow-ups on one project (rename, WhatsApp button,
  theme, move section, add page, embed form, …): each visibly
  applies, earlier changes survive, chat history persists on reload,
  undo restores the previous version, draft preview works
  (desktop/tablet/mobile) without 404, publish → public URL serves
  the new content, second page reachable via its redirect URL.
- Duplicate business name prompts did-you-mean/which-record instead
  of silently accepting; partial reference ("delete the catering
  form") offers choices.
- Form/ticket prompt typed inside Pages creates the form/ticket in
  its own app and lands there — never a page.

### E. Permission + tenant isolation (two workspaces, real RLS)
- Workspace B user cannot open workspace A's lead/deal/invoice/page
  by direct URL (404/denied, no data in page source).
- Viewer role: can view, every create/edit/delete control absent or
  refused with a reason; custom role `crm=none` hides CRM **and**
  quotes; `marketing=none` hides campaigns/forms/pages.
- Urbis proposal created in A cannot be confirmed from B; tool args
  with injected `org_id` are ignored.

### F. Failed actions never fake success
- Kill network (route abort) during save/delete/publish: UI shows
  the failure, record unchanged after reload, no success toast.
- Delete a record in a second tab, then save it in the first:
  zero-row write surfaces "nothing was changed", not "Saved".
- Invalid form submissions (missing required, bad phone) show field
  errors and create no lead.

### G. Responsive (390 / 768 / 1280)
- Dashboard, leads table, deals board, Books invoice, page builder,
  public site + enquiry form at each width: no horizontal page
  overflow (`scrollWidth <= clientWidth`), forms visible and
  submittable on mobile, brand name never truncated, builder
  desktop/tablet/mobile frames genuinely differ, tap targets usable.
- Screenshot each surface/width as a visual baseline; diffs reviewed
  by a human before updating baselines (no auto-accept).

### H. Analytics + email identity
- Published page visit increments analytics (after the known
  aggregation delay — poll with timeout, don't sleep blindly).
- Form/flow email carries the website/business name as sender
  identity, not the workspace name (assert in the test mailbox/log).

## Acceptance criteria for calling this done

- All A–H specs green in CI on Chromium, traces attached for any
  failure, zero retries-needed passes in the final run.
- Specs assert DB-visible effects (row created/changed/absent), not
  only toasts or URL changes.
- This file's status line updated to the run date + commit + CI link,
  with any scenario still unrun listed explicitly as NOT RUN.
- Until then: **NOT RUN** — do not cite this plan as coverage.
