# Cross-app test matrix — Phase 4 integration

One row per cross-app journey. "Proof" is the automated test that
walks it on a fake DB (no production, no real sends); live proof
still needs ram's retest after migrations are applied.

| # | Journey | Path (producer → event/mechanism → consumer) | Idempotency | Proof |
|---|---|---|---|---|
| 1 | Enquiry → CRM | Public form / page enquiry → `form.submitted` → lead/contact created with FK provenance (`mapped_record_id`) | Submission dedupe + unique email | `tests/phase3-growth-integration.test.ts` (chain), form mapping tests |
| 2 | CRM → task | `form.submitted`/`lead.created` → outbox `workflows` consumer → Automation `create_task` | Claim-first `(event_id, workflow_id)` | chain test: exactly one task, duplicate emit creates none |
| 3 | CRM → ticket | Automation `create_case` (or form ticket target) → Desk case with `lead_id`/`contact_id` FK | Same claim; case FK trigger drops cross-org ids | chain test |
| 4 | Ticket/task → automation | `case.created` / `task.overdue` (cron producer) → workflows | Schedule idempotency key per record per IST day | qa-automation + schedule-trigger test |
| 5 | Schedule → automation | Cron/tick → `schedule.daily`/`schedule.weekly` (Mon IST) → workflows | One event per org per IST day | schedule due/key test + `emitScheduleTriggers` |
| 6 | Branching automation | `branch … else … end_branch` markers → engine expansion; delay/approval inside a branch parks the true remainder | Parked remainder is the expanded list | branch expand/decision + live fake-DB run |
| 7 | Delayed automation | `delay` minutes/hours/until-time → `workflow_delayed_runs` → daily cron **or** `/api/cron/tick` (`processDueDelayedRuns`, shared) | Atomic claim + stale reclaim | delay timing test; tick route source |
| 8 | Campaign → audience | Segment (leads/contacts/subscribers/all, saved segment resolved) → consent filter → queued `campaign_members` → chunked send → resume | Per-member claim queued→sending; email dedupe | audience + chunk/resume fake-DB test |
| 9 | Subscriber → campaign | Form subscriber / newsletter double opt-in → `contacts.email_opt_in` stamped → subscribers audience + Newsletter segment | Suppression cleared only on recorded consent | audience test (opt-in required, never presumed) |
| 10 | WhatsApp inbound → CRM | Meta webhook → matched lead/contact, or unknown sender captured as lead when workspace resolves via keyword rule; STOP opts out everywhere | `provider_message_id` dedupe | webhook source + template-param tests |
| 11 | WhatsApp template broadcast | Approved template `{{n}}` params resolved per recipient (`{{1}}` = first name) → Meta components payload | Consent/DNC gates unchanged | payload/params tests |
| 12 | Import → CRM + automation | CSV + column mapping → records → capped `*.created` events; skipped rows → `import_jobs` error file | Import event cap + created-event keys | mapping/error-csv tests |
| 13 | Export → spreadsheet | `/api/export`, `/api/reports-export`, error file → `toCsv` formula-injection escaping | n/a | formula-cell tests |
| 14 | Analytics | Reports date range (query-level) + CSV export same range; caps labelled, never silent | n/a | date-range/truncation tests |
| 15 | Customer 360 | Lead/contact/account → deals/quotes/invoices/tickets/submissions by **FK only** (no email-string matching) | n/a (read) | FK-only source assertion + assembly test |
| 16 | Audit | `logAudit` with optional idempotency key → one row per key per org | Unique `(org_id, idempotency_key)` | migration + source assertion |
| 17 | Forms funnel | Views/starts counters + exact per-form submission counts (all rows, not latest 20) | n/a (read) | source assertion |

## Honest limits

- Delay/schedule firing cadence is the cron interval: daily on
  Vercel by default, sub-daily only if `/api/cron/tick` is pinged
  externally (CRON_SECRET required) or Vercel Cron is upgraded.
  Stored `run_at` is exact either way.
- Campaign chunk resume needs migration `20261223250000` for the
  queued status; before it, sends fall back to the legacy
  sequential path.
- Customer 360 sections are empty for legacy records with no FK
  link until the Phase 2 backfill/trigger links them — by design,
  rather than guessing by email.
- WhatsApp unknown-sender capture only happens when the workspace
  resolves unambiguously (keyword rule on the shared number);
  otherwise the message is dropped and logged, never guessed.
