# All-apps enhancement audit (Dev E, 2026-12-22)

Ram's ask: "more features in all apps, enhance all properties" — depth, not
count; no duplicates; visible feedback for every action (silent = broken).

## What the audit found (the pattern, not 20 separate bugs)

Banner/empty-state coverage was already strong (`DoneErrorBanner`,
`EmptyState`, confirm-before-delete almost everywhere). The real,
repeated gaps were:

1. **Most list pages could not be searched, filtered or sorted at all**
   (Forms, Campaigns, Books invoices, Projects, People directory, Quotes,
   Tasks, Activities, Notifications, Approvals, Automation, Cadences,
   WhatsApp history, Verticals, POS bills, Templates, Team members,
   Deals board, Calendar appointments, Wiki, custom Modules). Once a
   workspace had more than a screenful of records, finding one meant
   scrolling.
2. **"No X yet" lied when a filter matched nothing** (Leads, Contacts,
   Accounts, Inventory): a search with no hits claimed the workspace had
   no records — exactly the kind of false state that reads as data loss.
3. **Derived urgency was invisible**: overdue tasks/projects/deals,
   expiring quotes, out-of-stock vs low-stock, approvals waiting 6 days
   all looked identical to fresh records.
4. **Two silent actions**: logging an activity threw a crash page on error
   and redirected silently on success (the page didn't even read
   `?done/?error`); "Mark all read" ignored errors and gave no feedback.
5. **Misleading counts**: Inventory headline stats shrank when you
   searched; the Leads header showed the page size, not the total.

## What was added (one shared mechanism, no duplicates, no migration)

- `src/lib/list-enhance.ts` — pure, unit-tested helpers: tokenised
  multi-field search, status counts, distinct values, nulls-last sort,
  due/expiry/stock states, waiting-age labels.
- `src/components/list-toolbar.tsx` — one server-rendered GET toolbar
  (search + filter selects with live counts + sort + Clear) that always
  states **"Showing X of Y"**, plus `<NoResults>` ("records exist, none
  match — nothing was deleted", with Clear CTA). No client JS; composes
  with the existing `?done/?error` banners and saved views.
- Filtering is over the rows each page already fetches (org-scoped,
  RLS unchanged); the "X of Y" line keeps that honest. Server-paginated
  lists (Leads/Contacts/Accounts) filter/sort in the query instead.
- No schema change, no new table, no duplicate feature: existing search
  forms (Inventory, Desk) were extended in place, not replaced twice.

## Per app: found → added → remaining gap vs leader

| App | Found | Added | Remaining gap vs leader |
|---|---|---|---|
| CRM Leads | Search/status/bulk/views existed; header showed page size; filter-miss said "No leads yet" | Sort by score/name/newest (query-level), true total in header, Clear, honest no-results | No source/owner filter, no column chooser (Zoho/HubSpot) |
| CRM Contacts | Search only; filter-miss lied | Lifecycle-stage filter, name sort, result count, Clear, honest empty | No account/tag filter, no dedupe merge UI |
| CRM Accounts | Search/type; unescaped `%_` in search; filter-miss lied | Name sort, escaped search, count, Clear, honest empty | No industry/owner filter, no hierarchy view |
| CRM Deals | Pipeline board, forecast — but no way to find a deal | Board search (title/account/contact), closing-window filter (past close/today/soon), pipeline preserved, stats labelled pipeline-wide | No owner/amount-range filter, no list view toggle (Pipedrive) |
| Activities | No banner params, no search; log action crashed on error, silent on success; "YourBizzd to" typo | Search + type filter with counts, banner, action validates subject/kind/UUID and reports done/error honestly, label fixed | Related-record picker still paste-UUID (needs record search) |
| Tasks | Bulk existed; no search/filter; overdue invisible | Search, priority + due-state filters, overdue/today badges, overdue count in header | No assignee filter, no recurring-task UI |
| Calendar | Month grid + appointments; no way to find an appointment | In-month search + status filter (grid counts stay whole-month) | No week/day view, no drag reschedule (Google Calendar) |
| Forms | Draft/publish depth; list unsearchable | Search (name/headline/slug), live/paused/draft/archived filter with counts, name sort | No folder/tag organisation (Typeform/Jotform) |
| Campaigns | Create/duplicate/delete; list unsearchable | Search, status + type filters with counts, budget/name sort | No performance column on list (opens detail only) |
| Books | GST depth; invoice list unsearchable; partially-paid past-due not shown overdue | Search (number/customer/email), status filter incl. derived overdue, amount/due sort, partially-paid overdue badge fixed | Expenses/recurring lists still unfiltered; no date-range filter |
| Inventory | Search existed but shrank headline stats; filter-miss said "No inventory yet"; low = out-of-stock visually | Stock-state filter (out/low/in with counts), qty/value sort, stats over whole catalogue, out-of-stock badge, honest empty | No category/warehouse filter on list |
| Desk (Cases) | Views/dept/search/SLA already strong; no priority/status filter; no banner | Priority + status filters with counts, Clear, "showing X of Y", done/error banner | No assignee multi-select, no saved-filter editing in place |
| Projects | Status/budget/tasks; list unsearchable, overdue invisible | Search, status + overdue-open filter, due/budget sort, overdue/due-today badges | No owner/health filter, Gantt still view-only |
| People | Directory + attendance; directory unsearchable | Search (name/email/phone/role), department + status filters, joined sort — attendance list deliberately unfiltered | No birthday/anniversary or document-expiry view |
| Quotes | Accept-link flow; list unsearchable, expiry invisible | Search, status + expired-not-accepted filter, value/expiry sort, expired/expiring badges | No customer filter, no quote→invoice bulk convert |
| WhatsApp | Send/templates/broadcast; history unsearchable | History search (phone/text/template), direction + status filters with counts | No conversation threading by contact in history list |
| Automation | Recipes/builder/runs; workflow list unsearchable | Search, active/paused + trigger filters | No run-status filter on history, no folder grouping |
| Cadences | Steps/enrollments/performance; list unsearchable | Search + status filter (performance card stays whole-set) | No enrollment search |
| Approvals | Queue existed; no search/filter; waiting time invisible | Search, status + kind filters, waiting-longest sort, age badge (red ≥3d) | No bulk approve, no delegation/escalation |
| Notifications | Mark-all-read silent + error-swallowing; no filter | Unread/read filter + search, banner, action reports exact count / honest error | No per-item mark-read, no category grouping |
| POS | Day tally/khata; bills unsearchable | Bill search (customer/item), payment-mode filter, proper empty state | No date-range/day picker on bill list |
| Verticals | Register; unsearchable, due dates unflagged, plain-text empty | Search, industry + kind filters, overdue/due-today badges, real empty state | No per-vertical summary totals |
| Templates | 4 starter packs; no search/applied filter | Search + applied/not-applied filter with counts, no-results state | Only 4 packs; no preview of pack contents |
| Team & Billing | Team list unsearchable; Billing already bannered/plan-aware | Member search + role filter (workload/custom-role selects keep full list) | Billing payment history has no filter/export (small list, deferred) |
| Team Wiki | **No empty state at all**, no search | Search (title+content), title sort, proper empty state with CTA copy | No folders/tags/version history (Notion/Confluence) |
| Custom Modules | Power-Apps grouping; unsearchable | Search + published/draft/archived filter before grouping | No app-level record search from home |
| Analytics/Reports | Live KPIs, OKRs, contracts with renewal flags already | Audited only — no change this pass | No global date-range picker (biggest remaining gap) |
| Pages | Owned by responsive-page dev this pass | Not touched (conflict avoidance) | — |

## Silent-action fixes (detail)

- `logActivity` (`actions.ts`): was `throw` on DB error (crash page) +
  silent redirect. Now validates subject (required, capped), kind
  (whitelist), related UUID (format-checked with a helpful message),
  and redirects with `?done=Activity logged: …` / `?error=… Nothing was
  saved.` Activities page now renders the banner.
- `markNotificationsRead` (`suite-actions.ts`): was fire-and-forget.
  Now checks the error, counts updated rows, and banners
  "Marked N notifications as read" / "No unread notifications" /
  honest error.

## Honest limits of this pass

- List filtering covers the rows each page already loads (50–500,
  stated as "Showing X of Y"); it is not a whole-database search for
  very large workspaces. Leads/Contacts/Accounts are the exception
  (query-level). Raising limits or moving filters into queries is the
  follow-up if a workspace outgrows a page.
- No bulk actions were added beyond what existed — filters make the
  existing bulk bars (Leads/Contacts/Tasks) usable, but Approvals
  bulk-approve etc. remain gaps above.
- Not live-tested in a browser this pass; verified by typecheck + unit
  tests + code walk. Ram's retest is the proof, as always.
