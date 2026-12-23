import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addBusinessHours, appointmentEnd, buildOrgChart, dateRangesOverlap,
  expandRecurrence, findAppointmentConflicts, leaveWorkingDays,
  parseTicketRef, parseWikiBlocks, parseWikiInline, parseWorkDays,
  stripRePrefixes, ticketRefTag, wikiMatches,
} from "../src/lib/service-work.ts";

/**
 * Phase 3-B service/work completeness (docs/audit/service-work.md):
 * Desk email-to-ticket + attachments + bulk + business-hours SLA,
 * Projects CRM link/assignees/members/comments, People self-service
 * + holidays feeding leave + real org chart, Calendar
 * duration/conflicts/recurrence, Approvals one-engine convergence,
 * Wiki rich-ish/search/hierarchy/versions.
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ---------- Desk: business-hours SLA (IST) ---------- */

test("business hours: inside window adds plainly", () => {
  // Mon 2026-12-21 10:00 IST = 04:30Z; +4h -> 14:00 IST = 08:30Z
  assert.equal(
    addBusinessHours("2026-12-21T04:30:00.000Z", 4),
    "2026-12-21T08:30:00.000Z");
});

test("business hours: spills past close to next working day", () => {
  // Mon 17:00 IST + 4 business hours (9-18) -> Tue 12:00 IST
  assert.equal(
    addBusinessHours("2026-12-21T11:30:00.000Z", 4),
    "2026-12-22T06:30:00.000Z");
});

test("business hours: Sunday and holidays are skipped", () => {
  // Sat 2026-12-26 17:00 IST + 2h: 1h Sat, Sun skipped, Mon 10:00 IST
  assert.equal(
    addBusinessHours("2026-12-26T11:30:00.000Z", 2),
    "2026-12-28T04:30:00.000Z");
  // Same, but Monday is a holiday -> Tuesday 10:00 IST
  assert.equal(
    addBusinessHours("2026-12-26T11:30:00.000Z", 2,
      { startHour: 9, endHour: 18, workDays: [1, 2, 3, 4, 5, 6] },
      new Set(["2026-12-28"])),
    "2026-12-29T04:30:00.000Z");
});

test("business hours: before opening starts at opening; degenerate cfg falls back", () => {
  // Mon 06:00 IST + 1h -> Mon 10:00 IST
  assert.equal(
    addBusinessHours("2026-12-21T00:30:00.000Z", 1),
    "2026-12-21T04:30:00.000Z");
  assert.equal(
    addBusinessHours("2026-12-21T00:30:00.000Z", 1,
      { startHour: 18, endHour: 9, workDays: [] }),
    "2026-12-21T01:30:00.000Z");
  assert.deepEqual(parseWorkDays("1,2,3,4,5"), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseWorkDays("junk"), [1, 2, 3, 4, 5, 6]);
});

/* ---------- Desk: email threading refs ---------- */

test("ticket ref round-trips through reply subjects", () => {
  const id = "1a2b3c4d-5e6f-4789-abcd-ef0123456789";
  assert.equal(ticketRefTag(id), "[#YB-1a2b3c4d]");
  assert.equal(parseTicketRef(`Re: Login issue ${ticketRefTag(id)}`), "1a2b3c4d");
  assert.equal(parseTicketRef("Re: Login issue"), null);
  assert.equal(stripRePrefixes("Re: Fwd: Login issue [#YB-1a2b3c4d]"), "Login issue");
});

/* ---------- People: leave working days + org chart ---------- */

test("leave working days exclude Sundays and holidays, count Saturday", () => {
  // Fri 2026-12-25 .. Tue 2026-12-29: Fri, Sat, (Sun), Mon, Tue = 4
  assert.equal(leaveWorkingDays("2026-12-25", "2026-12-29"), 4);
  assert.equal(
    leaveWorkingDays("2026-12-25", "2026-12-29", new Set(["2026-12-25"])), 3);
  assert.equal(leaveWorkingDays("2026-12-27", "2026-12-27"), 0); // Sunday only
  assert.equal(leaveWorkingDays("2026-12-29", "2026-12-25"), 0);
  assert.equal(dateRangesOverlap("2026-01-01", "2026-01-05", "2026-01-05", "2026-01-09"), true);
  assert.equal(dateRangesOverlap("2026-01-01", "2026-01-04", "2026-01-05", "2026-01-09"), false);
});

test("org chart builds a real tree and survives cycles", () => {
  const staff = [
    { id: "ceo", manager_id: null },
    { id: "mgr", manager_id: "ceo" },
    { id: "rep1", manager_id: "mgr" },
    { id: "rep2", manager_id: "mgr" },
    { id: "loop1", manager_id: "loop2" },
    { id: "loop2", manager_id: "loop1" },
    { id: "orphan", manager_id: "missing" },
  ];
  const roots = buildOrgChart(staff);
  const flat: string[] = [];
  const walk = (nodes: typeof roots) => {
    for (const n of nodes) { flat.push(n.employee.id); walk(n.children); }
  };
  walk(roots);
  assert.deepEqual([...flat].sort(), staff.map((s) => s.id).sort());
  const ceo = roots.find((r) => r.employee.id === "ceo")!;
  assert.equal(ceo.children[0].employee.id, "mgr");
  assert.deepEqual(
    ceo.children[0].children.map((c) => c.employee.id).sort(),
    ["rep1", "rep2"]);
});

/* ---------- Calendar: conflicts + recurrence ---------- */

test("appointment conflicts are assignee-scoped and ignore cancelled", () => {
  const existing = [
    { id: "a", starts_at: "2026-12-21T04:30:00Z", ends_at: "2026-12-21T05:30:00Z", status: "booked", assignee_id: "u1" },
    { id: "b", starts_at: "2026-12-21T04:30:00Z", ends_at: "2026-12-21T05:30:00Z", status: "cancelled", assignee_id: "u1" },
    { id: "c", starts_at: "2026-12-21T04:45:00Z", ends_at: null, status: "booked", assignee_id: null },
  ];
  const slot = { startsAt: "2026-12-21T05:00:00Z", endsAt: "2026-12-21T05:30:00Z" };
  assert.deepEqual(
    findAppointmentConflicts(existing, { ...slot, assigneeId: "u1" }).map((x) => x.id),
    ["a"]);
  // Another assignee runs a parallel calendar.
  assert.deepEqual(
    findAppointmentConflicts(existing, { ...slot, assigneeId: "u2" }), []);
  // Shared (unassigned) calendar clashes with unassigned only.
  assert.deepEqual(
    findAppointmentConflicts(existing, { ...slot, assigneeId: null }).map((x) => x.id),
    ["c"]);
  // Back-to-back is not a clash; excluding itself is not a clash.
  assert.deepEqual(findAppointmentConflicts(existing, {
    startsAt: "2026-12-21T05:30:00Z", endsAt: "2026-12-21T06:00:00Z",
    assigneeId: "u1",
  }), []);
  assert.deepEqual(
    findAppointmentConflicts(existing, { ...slot, assigneeId: "u1", excludeId: "a" }),
    []);
  assert.equal(appointmentEnd("2026-12-21T04:30:00Z", 45), "2026-12-21T05:15:00.000Z");
  assert.equal(appointmentEnd("2026-12-21T04:30:00Z", null), "2026-12-21T05:00:00.000Z");
});

test("recurrence expands daily/weekly/monthly with month-end clamp and cap", () => {
  assert.deepEqual(
    expandRecurrence("2026-01-31T04:30:00Z", "monthly", 3),
    ["2026-01-31T04:30:00.000Z", "2026-02-28T04:30:00.000Z", "2026-03-31T04:30:00.000Z"]);
  assert.equal(expandRecurrence("2026-12-21T04:30:00Z", "weekly", 4).length, 4);
  assert.equal(expandRecurrence("2026-12-21T04:30:00Z", "daily", 999).length, 52);
  assert.deepEqual(
    expandRecurrence("2026-12-21T04:30:00Z", null, 4),
    ["2026-12-21T04:30:00.000Z"]);
});

/* ---------- Wiki: markdown-lite + search ---------- */

test("wiki blocks parse headings, checklists, quotes, code, dividers", () => {
  const blocks = parseWikiBlocks(
    "# SOP\nIntro **bold**\n- one\n- [ ] todo\n- [x] done\n> note\n```\ncode <b>\n```\n---");
  assert.deepEqual(blocks.map((b) => b.type),
    ["heading", "paragraph", "list", "quote", "code", "divider"]);
  const list = blocks[2] as Extract<typeof blocks[number], { type: "list" }>;
  assert.deepEqual(list.items.map((i) => i.checked), [null, false, true]);
  const code = blocks[4] as Extract<typeof blocks[number], { type: "code" }>;
  assert.equal(code.text, "code <b>"); // kept as text, never HTML
});

test("wiki inline parses bold/code/links and rejects javascript: URLs", () => {
  const segs = parseWikiInline("a **b** `c` [d](https://example.com) [e](javascript:alert(1))");
  assert.deepEqual(segs.map((s) => s.type),
    ["text", "bold", "text", "code", "text", "link", "text"]);
  assert.equal(wikiMatches({ title: "Refund SOP", body: "billing", tags: "ops" }, "refund ops"), true);
  assert.equal(wikiMatches({ title: "Refund SOP", body: "billing" }, "refund shipping"), false);
  assert.equal(wikiMatches({ title: "x" }, ""), true);
});

/* ---------- Wiring pins ---------- */

test("inbound email routes support inboxes to tickets and threads replies", () => {
  const route = read("src/app/api/inbound/email/route.ts");
  assert.match(route, /support_email/);
  assert.match(route, /createTicketCore/);
  assert.match(route, /parseTicketRef/);
  assert.match(route, /external_message_id/);
  assert.match(route, /kind: "customer", channel: "email"/);
  // Sales replies must not pollute Desk.
  assert.match(route, /department \|\| body\.create_ticket === true/);
  // CRM behaviour preserved.
  assert.match(route, /stopCadencesOnReply/);
  const deskActions = read("src/app/dashboard/desk-actions.ts");
  assert.match(deskActions, /ticketRefTag\(caseId\)/);
});

test("desk: bulk actions, attachments, business-hours SLA wiring", () => {
  const actions = read("src/app/dashboard/service-work-actions.ts");
  assert.match(actions, /export async function bulkUpdateTickets/);
  assert.match(actions, /organization_members/); // assignee validated in-org
  const queue = read("src/app/dashboard/cases/page.tsx");
  assert.match(queue, /bulk-tickets/);
  assert.match(queue, /memberName\.get\(agent\)/); // real leaderboard names
  const ticket = read("src/app/dashboard/cases/[id]/page.tsx");
  assert.match(ticket, /RecordFiles[^>]*relatedType="case"/);
  const core = read("src/lib/desk-ticket.ts");
  assert.match(core, /business_hours_only/);
  assert.match(core, /addBusinessHours/);
  assert.match(core, /from\("holidays"\)/);
});

test("projects: CRM link, members, comments, assignees wired", () => {
  const detail = read("src/app/dashboard/projects/[id]/page.tsx");
  assert.match(detail, /linkProjectCrm/);
  assert.match(detail, /addProjectMember/);
  assert.match(detail, /addProjectComment/);
  assert.match(detail, /assignProjectTask/);
  assert.match(detail, /RecordFiles[^>]*relatedType="project"/);
  const suite = read("src/app/dashboard/suite-actions.ts");
  assert.match(suite, /deal_id: dealId/);
  assert.match(suite, /assignee_id/);
});

test("people: self-service, org fields, holiday-aware leave", () => {
  const page = read("src/app/dashboard/people/page.tsx");
  assert.match(page, /My self-service/);
  assert.match(page, /requestMyLeave/);
  assert.match(page, /markMyAttendance/);
  assert.match(page, /buildOrgChart/);
  assert.match(page, /leaveWorkingDays/);
  assert.doesNotMatch(page, /Holidays feed reminder timing/);
  const actions = read("src/app/dashboard/service-work-actions.ts");
  assert.match(actions, /manager cycle/);
  assert.match(actions, /myEmployee/);
});

test("calendar: duration/conflict/recurrence, holidays+leave, honest copy", () => {
  const page = read("src/app/dashboard/calendar/page.tsx");
  assert.match(page, /duration_minutes/);
  assert.match(page, /recurrence/);
  assert.match(page, /holidayByDay/);
  assert.match(page, /leaveByDay/);
  assert.doesNotMatch(page, /connect Google Calendar/);
  assert.doesNotMatch(page, /Reminders go out via WhatsApp/);
  const batch5 = read("src/app/dashboard/batch5-actions.ts");
  assert.match(batch5, /findAppointmentConflicts/);
  assert.match(batch5, /expandRecurrence/);
  assert.match(batch5, /allow_conflict/);
});

test("approvals: one-engine mirror create/apply/close on every source", () => {
  const core = read("src/lib/approvals-core.ts");
  assert.match(core, /mirrorApproval/);
  assert.match(core, /applyApprovalSource/);
  assert.match(core, /closeApprovalMirror/);
  for (const src of ["leave_request", "expense_claim", "time_entry", "change_request"])
    assert.match(core, new RegExp(src));
  assert.match(read("src/app/dashboard/suite-actions.ts"), /mirrorApproval/);
  assert.match(read("src/app/dashboard/batch3-actions.ts"), /mirrorApproval/);
  assert.match(read("src/app/dashboard/batch4-actions.ts"), /mirrorApproval/);
  assert.match(read("src/app/dashboard/phase-actions.ts"), /mirrorApproval/);
  const phase2 = read("src/app/dashboard/phase2-actions.ts");
  assert.match(phase2, /applyApprovalSource/);
  assert.match(phase2, /assigned to another manager/);
  const page = read("src/app/dashboard/approvals/page.tsx");
  assert.match(page, /legacyLeave/); // unmirrored legacy rows still decidable
  assert.match(page, /decideChangeRequest/);
  // Change requests are decidable at last.
  assert.match(read("src/app/dashboard/service-work-actions.ts"),
    /export async function decideChangeRequest/);
});

test("wiki: hierarchy, rich render, versions, attachments", () => {
  const page = read("src/app/dashboard/help-internal/page.tsx");
  assert.match(page, /parseWikiBlocks/);
  assert.match(page, /wikiMatches/);
  assert.match(page, /restoreWikiVersion/);
  assert.match(page, /RecordFiles[^>]*relatedType="wiki_page"/);
  assert.match(read("src/app/dashboard/actions.ts"), /wiki_page_versions/);
});

test("migration is additive with grants, RLS, notify; registry owns new tables", () => {
  const sql = read("supabase/migrations/20261223243000_phase3_service_work.sql");
  for (const table of ["project_members", "project_comments", "wiki_page_versions"])
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`));
  assert.match(sql, /grant select, insert, update, delete/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /notify pgrst, 'reload schema'/);
  assert.match(sql, /approvals_pending_source_uidx/);
  assert.doesNotMatch(sql, /drop table|drop column/i);
  const registry = read("src/lib/feature-registry.ts");
  for (const table of ["project_members", "project_comments", "wiki_page_versions"])
    assert.match(registry, new RegExp(`"${table}"`));
});
