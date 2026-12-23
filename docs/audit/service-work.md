# Service & Work Audit — Desk, Projects, People, Calendar, Approvals, Team Wiki, Verticals

Phase 0+1 audit, branch `feature-audit`. Docs only; no code was changed for this audit.

## 0. Method, scope, status key

Verified against actual code, not docs: routes under `src/app/dashboard/{cases,projects,people,calendar,approvals,help-internal,verticals}` plus public surfaces (`src/app/kb/[slug]`, `src/app/portal/[token]`, `src/app/rate/[caseId]`), server actions (`src/app/dashboard/{actions,suite-actions,desk-actions,depth2-actions,depth3-actions,batch*-actions,phase*-actions}.ts`), lib (`src/lib/desk.ts`, `src/lib/desk-ticket.ts`, `src/lib/assignment.ts`, `src/lib/rating.ts`, `src/lib/apps.ts`), components (`src/components/project-board.tsx`, `src/components/depth2/projects-depth.tsx`, `src/components/depth3/{people,verticals}-depth.tsx`), migrations in `supabase/migrations/`, cron (`src/app/api/cron/daily/route.ts`), inbound email (`src/app/api/inbound/email/route.ts`), and `tests/`.

Benchmarks: Zoho Desk / Freshdesk (Desk), Zoho Projects / Asana (Projects), Zoho People + BambooHR with India payroll (People), Google Calendar (Calendar), Notion / Confluence (Wiki). Approvals and Verticals have no single named benchmark in the brief; judged against Zoho Approvals-style single-queue expectations and industry-suite (Zoho Verticals / Salesforce Industries-style) expectations respectively.

Each feature has **exactly one** status:

- **IMPLEMENTED AND VERIFIED** — traced end-to-end in code (route → action → table, org-scoped, write-failure checked where relevant). "Verified" here means code-traced, **not** live-proven in production and not DB-integration-tested (see §9: tests are mostly source-regex pins). Whether the additive migrations have actually been applied in Supabase is outside this audit; several features degrade silently pre-migration, which is noted where it matters.
- **IMPLEMENTED BUT PARTIAL** — real persistence/logic, but materially shallower than the benchmark or with a known defect/limit.
- **UI ONLY** — rendered claim/control with no backing logic, or copy that overstates what the code does.
- **MISSING** — benchmark-standard capability with no route/action/table found.
- **DUPLICATED** — a second implementation of a capability that already exists elsewhere in the suite.
- **BLOCKED BY INTEGRATION OR DATABASE** — code exists but cannot work until a migration/env/integration step outside the code is done.
- **REQUIRES EXTERNAL PROVIDER** — cannot be completed without a third-party service/account.

Headline verdict: **Desk is the deepest of the seven** (real thread, SLA policies, macros, views, help center, CSAT). **Projects and People are broad-but-shallow**: many real registers, but the core collaboration/payroll-compliance loops are partial. **Calendar is an appointment list with a month-count grid, not a calendar product. Approvals is a real but single-step queue whose "one engine" claim is false** (leave, expense claims, timesheets and change requests decide elsewhere). **Team Wiki is plain-text CRUD. Verticals is one generic register wearing six industry labels.**

One security-relevant defect found: the customer portal lists tickets filtered by workspace only, not by the portal customer's email (§1.3, P0).

## 1. Inventory

| App | Route(s) | Nav registration | Primary tables | Main action files | Public surface |
|---|---|---|---|---|---|
| Desk | `/dashboard/cases`, `/dashboard/cases/[id]`, `/dashboard/cases/settings` | `src/lib/apps.ts` id `desk` | `cases`, `case_messages`, `departments`, `sla_policies`, `macros`, `case_views`, `canned_replies`, `kb_articles`, `notes` | `actions.ts` (`createCase`, `updateCaseStatus`), `desk-actions.ts`, `batch2-actions.ts` (auto-assign/merge), `batch3-actions.ts` (`tagTicket`), `batch4-actions.ts` (`addKbArticle`), `phase-actions.ts` (canned replies) | `/kb/[slug]`, `/portal/[token]` (raise/list tickets), `/rate/[caseId]` |
| Projects | `/dashboard/projects`, `/dashboard/projects/[id]` (+ `/dashboard/tasks` shared task list) | `apps.ts` id `projects` | `projects`, `tasks`, `project_templates`, `project_milestones`, `project_checklist`, `change_requests`, `time_entries` | `suite-actions.ts`, `depth2-actions.ts`, `phase-actions.ts`, `batch-actions.ts`, `batch2-actions.ts` (clone), `batch3/4-actions.ts` | none (portal claims projects, shows none — §1.3) |
| People | `/dashboard/people`, `/dashboard/people/payslip/[id]` | `apps.ts` id `people` | `employees`, `leave_requests`, `attendance`, `payroll_runs`, `payslips`, `shifts`, `assets`, `announcements`, `holidays`, `expense_claims`, `checklist_state`, `record_files` | `suite-actions.ts`, `depth3-actions.ts` (payroll/shifts), `phase-actions.ts` (attendance), `batch3-actions.ts` | none (no employee self-service login) |
| Calendar | `/dashboard/calendar` | sidebar only (`src/app/dashboard/layout.tsx`); **not** in `SUITE_APPS` | `appointments` (+ read-only counts from `tasks`, `activities`) | `batch5-actions.ts` (`createAppointment`), `actions.ts` (`updateAppointment`, `cancelAppointment`) | none (no public booking page found) |
| Approvals | `/dashboard/approvals` | sidebar only; **not** in `SUITE_APPS` | `approvals` (+ side-effect writes to `expenses`, `quotes`, `workflow_delayed_runs`) | `phase2-actions.ts` (`requestApproval`, `decideApproval`), `batch3-actions.ts` (`requestDiscountApproval`) | none |
| Team Wiki | `/dashboard/help-internal` | `apps.ts` id `wiki` | `wiki_pages` | `batch5-actions.ts` (`addWikiPage`), `actions.ts` (`updateWikiPage`, `deleteWikiPage`) | none |
| Verticals | `/dashboard/verticals` | `apps.ts` id `verticals` | `vertical_records` | `batch5-actions.ts` (`addVerticalRecord`) | none |

Schema provenance (all additive, org-scoped, RLS + grants in the depth migrations): core tables in `20261215000000_yourbizz_core.sql` (`projects`, `tasks`, `cases`, `employees`, `leave_requests`); `canned_replies`/`attendance`/`project_milestones`/`time_entries` in `20261215160000_phases.sql`; `approvals`/`portal_tokens` in `20261215170000_phases6_10.sql`; `assets`/`announcements`/`holidays`/`expense_claims`/`project_checklist` in `20261215210000_groups_1_10.sql`; `kb_articles`/`change_requests` in `20261215220000_groups_200.sql`; `appointments`/`vertical_records`/`wiki_pages` in `20261215230000_groups_500.sql`; Desk depth (`departments`, `sla_policies`, `macros`, `case_views`, `case_messages`, ticket fields, seeded departments/SLA defaults) in `20261216190000_desk_depth.sql`; `project_templates` + task `start_date`/`percent_complete` + time-entry `approval_status` in `20261216210000_depth_batch2.sql`; `payroll_runs`/`payslips`/`shifts` + employee PF/ESI/UAN/bank-last4 columns in `20261216230000_depth_batch3.sql`.

List-size ceilings baked into pages (relevant to "verified"): Desk queue loads 300 tickets and filters/searches in memory (`cases/page.tsx`); Projects loads 50 projects / 200 tasks; People loads 200 employees / 50 leave requests; Approvals 100; Wiki 50; Verticals 100 (playbook counts 3,000); Calendar 200 appointments/month. Beyond those ceilings records silently disappear from the UI — no pagination on these lists.

## 2. Desk (benchmark: Zoho Desk / Freshdesk)

### 2.1 Feature matrix

| Feature | Status | Evidence |
|---|---|---|
| Ticket create with type/channel/priority/department/account/contact/customer email; SLA clocks from workspace policy | IMPLEMENTED AND VERIFIED | `createCase` (`actions.ts`) → shared core `createTicketCore` (`src/lib/desk-ticket.ts`) reads `sla_policies`, sets `sla_due_at` + `first_response_due_at`; types/channels/statuses in `src/lib/desk.ts`; form in `cases/page.tsx` |
| Queue: built-in views (all/mine/unassigned/urgent/breaching/waiting/archived), search, priority/status/department filters, KPI strip (open, breaching, avg first response, CSAT) | IMPLEMENTED AND VERIFIED | `cases/page.tsx` (in-memory over latest 300) |
| Saved custom views (status/priority/department/assignee/breaching) | IMPLEMENTED AND VERIFIED | `createCaseView`/`deleteCaseView` (`desk-actions.ts`), `case_views` table, pills in `cases/page.tsx`, editor in `cases/settings/page.tsx`. Limit: manager-only create; `is_shared` stored but never honoured in filtering — all views show to everyone |
| Ticket detail: conversation thread (public reply / internal note / customer), reply emails customer via Resend, first-response stamp, reply-and-set-status | IMPLEMENTED BUT PARTIAL | `replyToCase` (`desk-actions.ts`), `case_messages` + legacy `notes` merged in `cases/[id]/page.tsx`; email via `emailCustomer` → `sendEmail` only if Resend configured and `customer_email` present, failures swallowed. No attachments, no CC, no threading headers, no delivery status |
| Ticket fields edit (status/priority/type/department/assignee/category) with in-org validation | IMPLEMENTED AND VERIFIED | `updateCaseFields` (`desk-actions.ts`) validates department/assignee membership, emits `case.assigned`/`case.status_changed` via outbox; pinned in `tests/qa-app-audit.test.ts` ("Desk: ticket fields validate…") |
| Departments (CRUD, support email, seeded Support/Billing/Technical) | IMPLEMENTED BUT PARTIAL | `createDepartment`/`deleteDepartment`, settings page. Partial: no per-department agents, routing, business hours or SLA; `support_email` is display-only (no inbound routing uses it) |
| SLA policies per priority (first-response + resolution hours) | IMPLEMENTED BUT PARTIAL | `updateSlaPolicies`, `sla_policies`, `DEFAULT_SLA`/`slaLabel` (`src/lib/desk.ts`). Partial: wall-clock only — no business-hours/holiday calendar (Settings itself admits support hours are "recorded only", `settings/page.tsx`), no pause-on-waiting, no per-department/customer SLA, breach escalation is a daily cron that bumps priority to urgent + notifies admins (`api/cron/daily/route.ts` §3), not real-time |
| Macros (reply + status/priority/tags/assign-to-me in one click) | IMPLEMENTED AND VERIFIED | `createMacro`/`applyMacro` (`desk-actions.ts`), `macros` table, apply UI on ticket page; macro reply also emails customer |
| Canned replies | DUPLICATED | `canned_replies` + `createCannedReply` (`phase-actions.ts`) duplicates macro reply text; on the ticket page the canned-reply `<select>` has `onChange={undefined}` — it does not insert text, user must copy from a `<details>` list (`cases/[id]/page.tsx`). Copy on queue page says "copy, paste, send" |
| Child tickets / parent link, customer ticket history | IMPLEMENTED AND VERIFIED | `createChildTicket` inherits account/contact/department/priority/email; parent/children/history cards in `cases/[id]/page.tsx` |
| Merge duplicate tickets | IMPLEMENTED BUT PARTIAL | `mergeTickets` (`batch2-actions.ts`) moves `notes`, closes duplicate, sets `merged_into`; pinned in `tests/qa-app-audit.test.ts`. Partial: `case_messages` thread, tags, time and CSAT of the duplicate are **not** moved — conversation history is stranded on the closed ticket |
| Auto-assign unassigned (round-robin) | IMPLEMENTED BUT PARTIAL | `autoAssignTickets` (`batch2-actions.ts`): manual button, round-robin over non-viewer members, max 100. No skill/department/load routing, no on-create assignment, no away/online state. (`assignment_rules`/`pickAssignee` in `src/lib/assignment.ts` is leads-only and does not serve Desk) |
| Tags + tag counts, CSV export incl. CSAT | IMPLEMENTED AND VERIFIED | `tagTicket` (`batch3-actions.ts`), `/api/export?entity=cases` link on queue page |
| Time logged per ticket | IMPLEMENTED BUT PARTIAL | `addCaseTime` increments `cases.time_spent_minutes` (optimistic-concurrency guarded). Partial: aggregate minutes only — no per-agent entries, no billable flag, disconnected from Projects `time_entries` |
| CSAT rating link (signed) + CSAT/FRT stats + agent leaderboard | IMPLEMENTED BUT PARTIAL | `src/lib/rating.ts` HMAC link, `src/app/rate/[caseId]/page.tsx` writes `satisfaction_score`; stats in `cases/page.tsx`. Partial: link is shown to the agent to copy — never auto-sent on resolution; leaderboard shows raw `owner_id` prefixes ("Agent abc123…"), not names; no CES/NPS, no rating comment |
| Knowledge base authoring + public help center | IMPLEMENTED BUT PARTIAL | `addKbArticle` (`batch4-actions.ts`) from queue page; public `/kb/[slug]` search + category grouping over `kb_articles where published`. Partial: create-only in UI (no edit/unpublish/delete found), no article page/slug routing despite `slug`/`view_count` columns, no helpfulness feedback, no ticket deflection, help center needs service client (see §2.3) |
| Customer portal: raise ticket, list tickets | IMPLEMENTED BUT PARTIAL | `raiseTicket` in `src/app/portal/[token]/page.tsx` inserts `cases` with hardcoded 24h SLA, no channel/department/contact link, silent failure still redirects `?ticket=1`. **Defect: the portal ticket list query filters by `org_id` only — not by the customer's email — so any portal customer sees the workspace's 20 most recent ticket subjects/statuses** (invoices/quotes in the same file are correctly email-filtered) |
| Status-change WhatsApp to linked contact (opt-in + do-not-contact checked) | IMPLEMENTED BUT PARTIAL | `updateTicketStatusCore` (`src/lib/desk-ticket.ts`). Partial: only on status change via queue/Urbis path, not on agent reply; needs WhatsApp provider config (§2.3) |
| Sentiment watch | IMPLEMENTED BUT PARTIAL | `sentimentOf` (`src/lib/quality.ts`) keyword scoring over subject+description, counts on queue page. No stored sentiment use (`cases.sentiment` column unused here), no routing/alerting |
| Urbis desk tools (create/assign/status) sharing the same core | IMPLEMENTED AND VERIFIED | `desk.create_ticket`/`desk.assign_ticket`/`desk.update_ticket_status` in `src/lib/integration/tools.ts` + `tool-service-phase6.ts`, routed in `src/lib/urbis/do-route.ts`, sharing `src/lib/desk-ticket.ts` with the UI |
| Email-to-ticket (support inbox) | MISSING | `src/app/api/inbound/email/route.ts` matches sender to contact/lead and writes a note/activity only; unmatched senders create nothing; no ticket creation, no thread matching, department `support_email` unused |
| Live chat / chat widget | MISSING | `/widget/[slug]` renders a web form (`web_forms`), not chat; no chat tables/routes found |
| Phone/voice, call logging on ticket | REQUIRES EXTERNAL PROVIDER | `channel='phone'` is a label only; no telephony integration |
| WhatsApp-to-ticket | MISSING | WhatsApp inbox exists as its own app; no code path found converting a WhatsApp conversation/message into a `cases` row (status notifications go the other way) |
| Automation rules / blueprints (trigger-condition-action on tickets, approval stages) | IMPLEMENTED BUT PARTIAL | Generic Automation app fires on `case.created`/`case.status_changed`/`case.assigned` events (emitted in `actions.ts`/`desk-actions.ts`); no Desk-native rules UI, no blueprint/state-machine enforcement, no time-based triggers beyond daily SLA cron |
| Followers/watchers, @mentions, side conversations | MISSING | `cases.followers` jsonb column exists (desk-depth migration) but no UI/action reads or writes it |
| Attachments on tickets/replies | MISSING | No file upload in ticket thread (generic `record_files` exists elsewhere, not wired to `case` in the ticket page) |
| Custom fields on tickets | IMPLEMENTED BUT PARTIAL | Migration extends `custom_fields` entity check to `case` + `cases.custom_values`; no custom-field rendering found on Desk queue/ticket pages |
| Bulk actions (assign/status/tag many) | MISSING | Queue actions are per-ticket or whole-queue (auto-assign/merge pair) only |
| Agent collision/presence, typing, round-robin by availability | MISSING | No presence code found |
| Multi-brand help centers, custom domain, article versioning/localisation | MISSING | Single `/kb/[orgSlug]`, plain-text bodies |
| Reports (volume trends, SLA attainment %, agent performance over time) | IMPLEMENTED BUT PARTIAL | KPI strip + leaderboard + CSV on queue page; `reports/page.tsx` counts cases by status. No date-range reporting, no SLA attainment history |

### 2.2 Cross-app links (Desk)

Ticket ↔ contact/account: real FKs (`cases.contact_id`, `cases.account_id`), settable at create, shown on queue/detail, customer history on detail, WhatsApp status notice to contact. Ticket ↔ Pages: `EmbeddedOnPages` on queue page + page-flow support tickets insert into `cases` (`src/lib/page-flows/support.ts`). Ticket → Automation: domain events above. Ticket ↔ Books/Inventory: none found (no order/invoice context on ticket). Ticket ↔ Projects: none (child tickets only).

### 2.3 Blocked / provider dependencies (Desk)

- **BLOCKED BY INTEGRATION OR DATABASE**: departments/SLA/macros/views/thread require `20261216190000_desk_depth.sql` applied; settings page detects this and shows the migration hint, actions return the hint instead of fake success. Public help center, portal and rating pages require the service client (`SUPABASE_SECRET_KEY`); without it `/kb` renders empty and rating writes silently no-op while still showing "Thanks".
- **REQUIRES EXTERNAL PROVIDER**: customer reply email (Resend), WhatsApp status notices (WhatsApp provider), inbound email (provider webhook + `INBOUND_EMAIL_SECRET`, and even then it does not create tickets).

## 3. Projects (benchmark: Zoho Projects / Asana)

### 3.1 Feature matrix

| Feature | Status | Evidence |
|---|---|---|
| Project CRUD (name, description, status planned/active/on-hold/completed/cancelled, start/due, budget, client name) | IMPLEMENTED AND VERIFIED | `createProject`/`updateProject`/`updateProjectStatus` (`suite-actions.ts`), list + detail edit forms, date-order validation, audit events |
| Project list: search/filter (incl. overdue)/sort, progress %, hours/cost vs budget, hourly rate | IMPLEMENTED AND VERIFIED | `projects/page.tsx`, `updateProjectRate` (`batch-actions.ts`), `ProjectsDepth` progress strip |
| Kanban board (To do / In progress / Done, button-move) | IMPLEMENTED BUT PARTIAL | `src/components/project-board.tsx` + `moveProjectTask` (`depth2-actions.ts`) with dependency gate + percent_complete side-effects. Partial: 3 fixed columns, no drag-and-drop, no custom statuses/sections, no assignee/avatar/dates editing on cards, tasks cannot be created/edited from the detail page at all (creation lives on the list page) |
| Gantt timeline | UI ONLY | Read-only bar rendering in `projects/[id]/page.tsx` from task `start_date`/`due_at`; no drag, no dependency lines, no zoom, no baseline. (List page copy also calls milestones "your Gantt-lite" — two different things claiming Gantt) |
| Tasks (title, priority, due date) on project | IMPLEMENTED BUT PARTIAL | `createProjectTask` (`suite-actions.ts`) sets owner = creator; **no assignee picker, no description, no start date, no estimate** in the create form, though columns exist. Task editing generally lives in `/dashboard/tasks` (create/toggle/blocker), not per-project |
| Task dependencies (blocked-by gate) | IMPLEMENTED BUT PARTIAL | `setTaskBlocker` (`batch2-actions.ts`, UI on `/dashboard/tasks`), gate enforced in `moveProjectTask`, blocked badge on board. Partial: single blocker, no cycle detection beyond self-block, not settable from project pages |
| Subtasks | MISSING | `tasks.parent_task_id` column exists (`20261215220000_groups_200.sql`); no UI/action uses it |
| Milestones | IMPLEMENTED AND VERIFIED | `addMilestone`/`toggleMilestone` (`phase-actions.ts`), `project_milestones`, list-page card |
| Project templates (task list with day offsets/durations → dated project) | IMPLEMENTED AND VERIFIED | `createProjectTemplate`/`createProjectFromTemplate`/`insertTemplateTasks` (`depth2-actions.ts`), `project_templates`; template tasks get start/due dates. Limit: no assignees/milestones/dependencies in templates, no template edit/delete |
| Clone project (tasks + milestones) | DUPLICATED | `cloneProject` (`batch2-actions.ts`, labelled "Clone as template") overlaps templates; copies only title/description/priority of tasks (loses dates/blockers/percent), milestones keep original due dates |
| Time tracking + timesheet approvals | IMPLEMENTED BUT PARTIAL | `logTime` (`phase-actions.ts`) → `time_entries` (pending), `approveTimeEntry` (`depth2-actions.ts`, manager-gated), approved-time stat on detail. Partial: log against project only (not task), no timer, no work-date/note editing, no billable toggle in UI, approved time never becomes an invoice |
| Budget / cost / margin / retainer burn / risks / health RAG | IMPLEMENTED BUT PARTIAL | `projects/page.tsx` computations from `budget_paise`, `hourly_rate_paise`, `retainer_hours`, `risks`, `health`; `updateProjectRisks` (`batch3-actions.ts`), `setProjectHealth` (`batch4-actions.ts`). Partial: single blended rate, cost counts all logged hours (incl. pending/rejected), no actuals from Books, risks is one free-text field |
| Deliverable checklist | DUPLICATED | `project_checklist` + `addChecklistItem`/`toggleChecklistItem` (`batch3-actions.ts`) is a second task-like list beside `tasks` (no assignee/due/priority) |
| Change requests | IMPLEMENTED BUT PARTIAL | `addChangeRequest` (`batch4-actions.ts`), `change_requests` with cost + status shown. Partial: no approve/reject action found — status can never leave its initial value from the UI; not linked to Approvals or Books |
| Project ↔ client/account/deal | IMPLEMENTED BUT PARTIAL | `projects.account_id` FK exists in core schema and clone copies it, but create/edit UI uses free-text `client_name` only; no account picker, **no deal link at all** (no `deal_id`, no won-deal → project flow found) |
| Team members / assignees / workload | MISSING | No project-member table; task `owner_id` is creator; no assignment UI, no capacity/workload view (Asana/Zoho core) |
| Comments/discussions, @mentions, activity feed per project | MISSING | No project comment table/UI found (`notes.related_type` check does not include `project`) |
| Files/documents per project | MISSING | `record_files` not wired to projects in project pages |
| Issues/bugs module, sprints, epics | MISSING | No tables/routes found |
| Client portal project view / milestone approval | UI ONLY | Portal file header claims "invoices, tickets and projects" and Projects page copy says "client milestone approval happens in the customer portal" — `src/app/portal/[token]/page.tsx` contains no project query or milestone UI |
| Reports (utilisation, project profitability over time, burndown) | IMPLEMENTED BUT PARTIAL | In-page margin/retainer figures only; no report routes for projects |
| Automation on project events | IMPLEMENTED BUT PARTIAL | Workflow action can create a project (`src/lib/workflows.ts`); no project.* domain events emitted from project actions found (audit only) |

### 3.2 Cross-app links (Projects)

Project → tasks/time/milestones: real FKs. Project ↔ CRM: weak (free-text client, unused `account_id`, no deal link — the single biggest SMB gap here: won work cannot become delivery work). Project → Books: none (approved time/budget never invoiced; change-request cost never billed). Project → Calendar: tasks due appear as month counts only. Project → People: time entries carry `profile_id` (login user), not `employee_id` — payroll and project time are disconnected.

## 4. People — HR & India payroll (benchmark: Zoho People / BambooHR)

### 4.1 Feature matrix

| Feature | Status | Evidence |
|---|---|---|
| Employee directory CRUD (name/email/phone/department/job title/joined/salary/basic/PF/ESI toggles), search/filter/sort, deactivate/reactivate | IMPLEMENTED AND VERIFIED | `createEmployee`/`updateEmployee`/`deactivateEmployee`/`reactivateEmployee` (`suite-actions.ts`, manager-gated, audit), `people/page.tsx` directory. Limits: 200-row load; department is free text (not the Desk `departments` table); no employee detail page |
| Employee ↔ login user link | IMPLEMENTED BUT PARTIAL | `employees.profile_id` FK exists; no UI sets it — employees and workspace members (`organization_members`, Team page) are parallel lists that can drift |
| Leave requests + manager approve/reject + balance | IMPLEMENTED BUT PARTIAL | `createLeaveRequest`/`decideLeaveRequest` (`suite-actions.ts`, pending-only conditional update, pinned in `tests/qa-app-audit.test.ts`), balance computed in `people/page.tsx` from approved requests vs `leave_quota_days` (default 18). Partial: single quota for all leave types, calendar-day counting (weekends/holidays counted), no half-day, no accrual/carry-forward, no overlap/conflict check, no manager-chain, request can be filed for any employee by anyone (no self-service identity), approved leave does not write attendance or set `on_leave` status |
| Attendance (today marking: present/absent/half-day/leave; CSV export) | IMPLEMENTED BUT PARTIAL | `markAttendance` (`phase-actions.ts`, upsert on employee+date, in-org check), today grid + `/api/export?entity=attendance|employees`. Partial: manager marks everyone, no check-in/out times, no geo/selfie/biometric, no regularisation requests, no monthly register view in UI (CSV only), back-dating possible via action but no UI |
| Payroll run: PF 12% (₹15k wage cap), ESI 0.75% ≤₹21k, PT ₹200 (₹0 <₹10k), TDS new-regime slab estimate with 87A rebate + cess, LOP from absent/half-days, draft → finalize, re-run upserts | IMPLEMENTED BUT PARTIAL | `runPayroll`/`finalizePayroll`/`tdsMonthly` (`depth3-actions.ts`), `payroll_runs`/`payslips`, `PeopleDepth` table. Partial/compliance limits: PT is one flat rule (state slabs differ), TDS ignores declarations/regime choice/perquisites/previous employment, no employer PF/ESI split, no bonus/arrears/reimbursements/overtime, no salary revisions history, finalize does not actually lock (re-running the month upserts over a finalized run and resets it to draft), zero-salary employees get ₹0 slips silently included, LOP uses calendar days and only marked absences |
| Payslip view (earnings/deductions/net, print) | IMPLEMENTED BUT PARTIAL | `people/payslip/[id]/page.tsx`. Partial: no PDF generation/email to employee, no UAN/ESI number/bank/paid-days on slip (columns `uan`/`bank_last4` exist, never captured in UI), "indicative — verify with your CA" disclaimer on slip |
| Statutory filings/exports (PF ECR, ESI, PT, TDS 24Q/Form 16, bank transfer file) | MISSING | Only employees/attendance CSV; page copy explicitly offloads Form 16 to "export CSV for your accountant" |
| Shift roster (assign named shift + times per employee/day) | IMPLEMENTED BUT PARTIAL | `assignShift` (`depth3-actions.ts`), `shifts` upsert, upcoming list in `PeopleDepth`. Partial: one shift/day, no rotation patterns, no swap requests, roster not compared against attendance, no overtime calculation (page copy claims overtime "visible from attendance exports" — attendance has no hours, so it is not) |
| Announcements, holidays | IMPLEMENTED BUT PARTIAL | `addAnnouncement`/`addHoliday` (`batch3-actions.ts`), shown on People page. Partial: announcements have no audience/expiry/read state and are not pushed anywhere; **holidays feed nothing** — copy claims "Holidays feed reminder timing and SLA expectations" but no code reads `holidays` outside this page (SLA is wall-clock, leave counting ignores holidays, Calendar does not show them) |
| Asset register | IMPLEMENTED BUT PARTIAL | `addAsset` (`batch3-actions.ts`), `assets` list. Partial: create-only UI (no return/lost/edit despite status column), no serial/value/condition |
| Expense claims + approve/reject | IMPLEMENTED BUT PARTIAL | `submitExpenseClaim`/`decideExpenseClaim` (`batch3-actions.ts`, decision validation pinned in tests). Partial: no receipt upload, no category/policy limits, approved claim does not post to Books or payroll (unlike Approvals expense, §6), "paid" status exists in action but no UI button |
| Onboarding/exit checklists | IMPLEMENTED BUT PARTIAL | `checklist_state` toggles (`checklist-actions.ts`) with fixed item lists in `people/page.tsx`. Partial: **workspace-global, not per-employee** — ticking "Offer letter filed" ticks it for everyone |
| Employee documents | IMPLEMENTED BUT PARTIAL | `RecordFiles` wired with `relatedType="employee"` + employee picker on People page (private bucket per copy). Partial: no document categories/expiry, no employee self-upload |
| Salary structure card | DUPLICATED | Indicative Basic/HRA/PF recomputed in `people/page.tsx` beside the real payroll computation in `depth3-actions.ts`; two formulas to keep in sync (currently consistent only when basic = 50%) |
| Org chart & emergency contacts | UI ONLY | Flat list of name/designation/department/emergency contact in `people/page.tsx`; `employees.manager_id` and `emergency_contact` columns exist but no UI captures them, no hierarchy rendering. `designation` is read but employee forms write `job_title` |
| Recruitment/ATS, onboarding workflows, performance reviews/OKR linkage, training/LMS, surveys | MISSING | No tables/routes found in People (`okrs` table exists elsewhere, not surfaced here; `performance_notes` column unused) |
| Employee self-service (own leave/attendance/payslips) | MISSING | No employee login surface; everything is manager-operated. BambooHR/Zoho People core expectation |
| Attendance devices / biometric / geo check-in | REQUIRES EXTERNAL PROVIDER | No integration code found |
| Payroll disbursement (bank payout), PF/ESI/PT payment | REQUIRES EXTERNAL PROVIDER | Net pay computed only; no payout rails |
| Leave/attendance → automation | IMPLEMENTED BUT PARTIAL | Daily cron emits `leave.requested` events (`api/cron/daily/route.ts` §810+); no event on leave decision or attendance |

### 4.2 Cross-app links (People)

People → payroll: attendance absences drive LOP (real). People ↔ Team/members: unlinked parallel lists (above). People ↔ Projects: none (time is by login profile). People ↔ Books: payroll totals never post as expense/journal; expense claims never post. People ↔ Approvals: leave kind exists in Approvals but leave decisions happen in People (§6 duplicates). People ↔ Calendar: holidays/leave/shifts do not appear on Calendar.

### 4.3 Blocked (People)

- **BLOCKED BY INTEGRATION OR DATABASE**: payroll/shifts/PF-ESI toggles require `20261216230000_depth_batch3.sql`; actions return the migration hint. Employee create/update silently fall back to pre-migration columns, dropping PF/ESI flags without telling the user.

## 5. Calendar (benchmark: Google Calendar)

| Feature | Status | Evidence |
|---|---|---|
| Month grid with per-day counts of tasks due / activities / appointments, prev/next month, today highlight | IMPLEMENTED BUT PARTIAL | `calendar/page.tsx`. Partial: counts only — day cells are not clickable, event titles not shown, activities plotted by `created_at` (when logged, not when scheduled), no week/day/agenda views |
| Appointments: book (customer/phone/service/when), list for month, search/filter by status, edit, cancel, statuses booked/done/no-show/cancelled | IMPLEMENTED AND VERIFIED | `createAppointment` (`batch5-actions.ts`), `updateAppointment`/`cancelAppointment` (`actions.ts`, manager-gated, validated), `appointments` table |
| Appointment integrity (duration/end time, conflict/double-booking check, staff/resource assignment, timezone) | MISSING | Schema has only `starts_at`; create action does not even validate the date or customer name (defaults to now), no overlap check, no assignee — two staff cannot run separate calendars |
| Appointment ↔ contact/account/deal link | MISSING | Free-text customer name/phone/email; no FKs, so no CRM history, no reminder consent checks |
| Reminders (email/WhatsApp before appointment) | UI ONLY | Copy says "Reminders go out via WhatsApp/email when those keys are configured"; no reminder code reads `appointments` (cron has no appointment section) |
| Google Calendar sync / iCal feed / Outlook | UI ONLY | Copy tip: "connect Google Calendar from your Google account settings…" — no OAuth, sync, or `.ics` code found anywhere in `src/` |
| Recurring events, invites/RSVP, Meet/video links, shared/team calendars, availability/free-busy, public booking page | MISSING | No recurrence/invite/attendee schema or routes; public booking would additionally need a provider for Meet links (**REQUIRES EXTERNAL PROVIDER** for video conferencing specifically) |
| Leave/holidays/shifts/project milestones on calendar | MISSING | Calendar reads only `tasks`, `activities`, `appointments` |
| Urbis highlight landing on appointment month | IMPLEMENTED AND VERIFIED | `?highlight=` handling in `calendar/page.tsx` |

Verdict: an appointments register with a count grid. Against Google Calendar it is missing the defining capabilities (events with attendees, recurrence, sync, sharing, reminders). For SMB service businesses the appointment half is usable; the calendar half is not.

## 6. Approvals

| Feature | Status | Evidence |
|---|---|---|
| Request approval (discount/expense/leave/other, title, amount, detail) | IMPLEMENTED AND VERIFIED | `requestApproval` (`phase2-actions.ts`), `approvals` table, form in `approvals/page.tsx` |
| Queue: pending count, search, status/kind filters, sort (newest/oldest/amount), age badge (red ≥3 days) | IMPLEMENTED AND VERIFIED | `approvals/page.tsx` (latest 100) |
| Decide (approve/reject, manager-gated, claim-first conditional update so two managers cannot double-apply) | IMPLEMENTED AND VERIFIED | `decideApproval` (`phase2-actions.ts`) |
| Side-effect: approved expense posts to Books `expenses` | IMPLEMENTED AND VERIFIED | `decideApproval`; failure reverts approval to pending with explicit message |
| Side-effect: discount approval applies/clears quote discount | IMPLEMENTED BUT PARTIAL | Parsed from free-text `detail` (`quote_id=…;discount_percent=…`) written by `requestDiscountApproval` (`batch3-actions.ts`, >10% needs approval, ≤10% applies directly). Partial: fragile text protocol, no FK columns; a manually-typed discount approval does nothing on decision |
| Side-effect: resume automation parked at approval gate | BLOCKED BY INTEGRATION OR DATABASE | `decideApproval` → `resumeWorkflowApproval` needs service client (`SUPABASE_SECRET_KEY`); without it the code honestly reports resume PENDING and the parked run stays stuck (re-deciding does not resume it) |
| "One approval engine for discounts, expenses, leave and anything else" | UI ONLY | Page header/comment claim. In code: leave decides in People (`decideLeaveRequest`), expense claims decide in People (`decideExpenseClaim`), timesheets decide in Projects (`approveTimeEntry`), change requests have no decision at all. Approvals `leave` kind has no side-effect and no link to `leave_requests` |
| Approver assignment / routing by amount/department, multi-level chains, delegation, escalation/reminders | MISSING | Any manager can decide any request; no `approver_id`, no levels, no notifications to approvers/requester found, no SLA |
| Self-approval prevention | MISSING | Requester who is also a manager can approve their own request; no check in `decideApproval` |
| Comments, attachments, audit trail UI | MISSING | Decision stores `decided_by`/`decided_at` but page does not show who decided or when; no comment thread |
| Urbis handling | IMPLEMENTED BUT PARTIAL | `src/lib/urbis/parser.ts` deliberately refuses to approve/reject by prompt and routes to the app; read-only queue visibility only |

## 7. Team Wiki (benchmark: Notion / Confluence)

| Feature | Status | Evidence |
|---|---|---|
| Create / edit / delete wiki page (title + plain-text body), manager-gated edit/delete | IMPLEMENTED AND VERIFIED | `addWikiPage` (`batch5-actions.ts`), `updateWikiPage`/`deleteWikiPage` (`actions.ts`), `wiki_pages` table (title/body/org only), `help-internal/page.tsx` |
| Search + sort (newest / title A–Z) | IMPLEMENTED AND VERIFIED | In-memory over latest 50 pages, `help-internal/page.tsx` |
| Rich text / markdown rendering, images, tables, embeds | MISSING | Body rendered `whitespace-pre-wrap` plain text; no editor, no attachments |
| Page hierarchy/spaces, parent-child, sidebar tree | MISSING | Flat list; no parent column |
| Version history, diff, restore | MISSING | No versions table; edit overwrites |
| Comments, reactions, @mentions, page permissions, sharing links | MISSING | No tables/UI; every workspace member sees every page (RLS org-level) |
| Author / last-edited metadata | MISSING | Schema has no author column; UI shows no dates |
| Templates (SOP/playbook starters) | MISSING | Empty-state copy suggests SOPs; no template content |
| Wiki ↔ Desk KB relationship | DUPLICATED | Internal knowledge (`wiki_pages`) and customer knowledge (`kb_articles`) are separate stores with separate authoring; an SOP cannot be promoted to a help article or vice versa |
| Urbis routing (wiki prompt → Team Wiki, never Pages) | IMPLEMENTED AND VERIFIED | Pinned in `tests/integration-matrix.test.ts` ("wiki page goes to Team Wiki, never Pages") |

Verdict: a shared notes list. Fine as an SOP scratchpad for a 5-person team; not a Notion/Confluence alternative in any structural sense.

## 8. Verticals

| Feature | Status | Evidence |
|---|---|---|
| Generic record register: industry (education/real-estate/manufacturing/logistics/retail/services/general), free-text kind with datalist suggestions, title/detail/amount/due date; search + industry/kind filters; overdue/due-today badges | IMPLEMENTED AND VERIFIED | `addVerticalRecord` (`batch5-actions.ts`), `vertical_records`, `verticals/page.tsx` (latest 100) |
| Industry playbook cards with live record/open/value counts | IMPLEMENTED BUT PARTIAL | `VerticalsDepth` (`src/components/depth3/verticals-depth.tsx`) aggregates real rows. Partial: cards are not clickable filters; playbook kind lists in the component disagree with the page's `VERTICALS` kinds (e.g. retail "Orders/Returns/Stock counts" vs page offer/gift_card/loyalty/franchise; services "AMC contracts" vs package/membership/queue_token/class) |
| Record lifecycle (edit, status change, delete, assign, link to contact/account) | MISSING | Create-and-list only; `status` column exists (counted as "open") but no action ever changes it, so every record is open forever; no FKs to CRM |
| Industry workflows (admission→fee schedule, property→booking→agreement, work order→QC→dispatch, trip→POD, AMC renewal) | MISSING | Kinds are labels; no state machines, no related records, no documents, no calculations. Nothing distinguishes an "admission" from a "trip" in code |
| Vertical ↔ Books/CRM/Inventory integration (fee→invoice, booking→deal, dispatch→stock) | MISSING | Amount is a display number; no posting anywhere |
| Whole module vs Custom Modules | DUPLICATED | `custom_modules`/`custom_records` (`/dashboard/modules/[slug]`) already provide user-defined record types with fields; Verticals is a second, weaker generic-record system with hardcoded industry labels |

Verdict: the weakest of the seven. It records that something exists; it does not run any vertical process. Either invest in one real vertical workflow or fold this into Custom Modules with industry starter templates.

## 9. Tests & verification limits

- Relevant pins: `tests/qa-app-audit.test.ts` (Desk field validation, merge pre-checks, leave/expense decision validation, project health/status validation, payroll month format), `tests/integration-matrix.test.ts` (leave/attendance routing, wiki routing, approvals/verticals read), `tests/cross-app.test.ts` (desk tools allowlist; `people.run_payroll` explicitly **not** allowlisted for Urbis), `tests/core-crud.test.ts`, `tests/cross-app-embeds.test.ts` (Desk embed on Pages).
- These tests are predominantly **source-text regex assertions** (`readFileSync` + `assert.match` on function bodies, per `qa-app-audit.test.ts` header: "DB-backed behaviour is covered by helper unit tests"). There is no DB-backed test of payroll arithmetic (PF/ESI/PT/TDS/LOP), SLA clock setting, macro application, merge thread loss, portal scoping, or approval side-effects found. "IMPLEMENTED AND VERIFIED" in this audit therefore means code-traced end-to-end, not executed against a database or proven live.
- Migration application state in production Supabase was not checked (docs-only audit); schema-gated features above assume the Dec 15–16 migrations are applied. Several actions degrade silently pre-migration (employee PF/ESI flags, ticket extended fields, project client name), which can mask a missing migration as data loss.

## 10. Duplicates register

| # | Duplicate | Evidence | Cost |
|---|---|---|---|
| D1 | Canned replies vs Macros (both store reply text; canned insert is copy-paste) | `canned_replies`/`phase-actions.ts` vs `macros`/`desk-actions.ts`; dead `<select onChange={undefined}>` on ticket page | Agents maintain two libraries; one doesn't insert |
| D2 | Internal notes in `notes` (legacy) vs `case_messages kind='internal'` | Ticket page merges both streams | Merge moves notes but not messages; history splits |
| D3 | Ticket time (`cases.time_spent_minutes`) vs project time (`time_entries`) | `addCaseTime` vs `logTime` | No unified utilisation/billing |
| D4 | Project checklist vs project tasks | `project_checklist` vs `tasks` | Two progress numbers |
| D5 | Clone-project vs project templates | `cloneProject` vs `createProjectFromTemplate` | Clone loses dates; templates lack milestones |
| D6 | Approval decisions in four places (Approvals, leave, expense claims, timesheets) + change requests undecidable | §6 | "One queue" claim false; managers hunt |
| D7 | Wiki (`wiki_pages`) vs KB (`kb_articles`) | §7 | Knowledge written twice |
| D8 | Verticals register vs Custom Modules | §8 | Two generic-record systems, Verticals weaker |
| D9 | Employees vs workspace members; Desk `departments` vs employee free-text department | §4.1 | Parallel people/department lists drift |
| D10 | Salary-structure card formula vs payroll formula | `people/page.tsx` vs `depth3-actions.ts` | Divergence risk on statutory display |
| D11 | Lead assignment rules vs Desk auto-assign | `src/lib/assignment.ts` (leads) vs `autoAssignTickets` | Two routing concepts, Desk one is manual |
| D12 | Gantt (detail bars) vs "Gantt-lite" milestones copy | §3.1 | Claim confusion |

## 11. Cross-app link summary

| Link | State |
|---|---|
| Ticket ↔ contact/account | Real FKs, history, WhatsApp status notice. Strongest link in scope |
| Ticket ↔ Pages forms / portal / KB / CSAT | Real, with portal scoping defect (§2.1) |
| Ticket → Automation events | Real (`case.created/status_changed/assigned`) |
| Ticket ↔ order/invoice/project | Missing |
| Project ↔ deal/account | Missing in UI (unused `account_id`, free-text client, no `deal_id`) |
| Project time → invoice; change request → bill | Missing |
| Employee ↔ login user; payroll → Books; claim → Books/payroll | Missing |
| Attendance → payroll LOP | Real |
| Leave/holidays/shifts → Calendar/SLA | Missing (copy claims otherwise) |
| Appointment ↔ contact/deal; reminders | Missing |
| Approval → Books expense / quote discount / automation resume | Real (resume blocked without service key) |
| Wiki ↔ KB; Vertical record ↔ anything | Missing / duplicated |

## 12. Priority gaps for SMBs

**P0 — fix before selling on these apps**
1. Portal ticket list leaks other customers' tickets (org-only filter, `src/app/portal/[token]/page.tsx`). Scope by customer email/contact like invoices already are.
2. Payroll finalize does not lock; re-running a finalized month silently overwrites payslips and resets status to draft (`runPayroll` upsert). Add a finalized guard.
3. Self-approval allowed in Approvals; add requester ≠ decider (owner override if needed).

**P1 — core-loop completeness**
4. Desk email-to-ticket: inbound mail should create/thread tickets (department `support_email` routing); today support email lands as a CRM note or nothing.
5. Project ↔ deal/account link + won-deal → project creation; task assignees (member picker) — without these Projects cannot run client delivery for a team.
6. Approvals: route leave/expense-claim/timesheet decisions into the one queue (or drop the claim); add approver notification + decided-by display.
7. Calendar: appointment duration + conflict check + contact link + real reminders; remove/replace the Google Calendar and reminder copy until true.
8. People: employee self-service for leave/payslips (even read-only via portal-style link), per-employee onboarding checklist, holidays actually feeding leave counting.
9. Merge tickets must move `case_messages`; canned replies must insert or be merged into macros.

**P2 — depth vs benchmark**
10. Desk: business-hours SLA + pause-on-waiting, attachments, bulk actions, KB edit/unpublish + deflection, auto-send CSAT on resolution, agent names on leaderboard.
11. Projects: task edit/assignee/subtasks from board, comments, files, approved-time → invoice, change-request decision + billing.
12. People/payroll: state PT slabs, Form 16/PF-ECR/ESI exports, payslip email/PDF with UAN/bank, salary revision history, attendance check-in/out.
13. Wiki: markdown rendering, hierarchy, version history, author/dates — or reposition honestly as "team notes".
14. Verticals: pick one vertical and build its workflow end-to-end, or retire into Custom Modules templates; at minimum add edit/status/delete and CRM links.
15. Remove list ceilings (300/200/100/50) via server-side filtering/pagination before any workspace outgrows them silently.

**Honest-claims cleanup (copy vs code)**: Calendar Google-sync tip + reminders line; People holidays-feed-SLA, overtime-from-exports, org-chart heading; Projects portal milestone-approval line; Approvals "one engine" header; Verticals playbook kind lists vs form kinds; Desk settings "escalate" (daily cron, priority bump only).
