/**
 * Phase 3-B service/work engine — pure, own-engine helpers shared by
 * Desk, Projects, People, Calendar, Approvals and Team Wiki.
 * No external calls; every function is deterministic and unit-tested
 * in tests/phase3-service-work.test.ts.
 *
 * Timezone note: business-hours math is done in Asia/Kolkata wall
 * clock (fixed UTC+05:30, India has no DST), matching the rest of
 * the suite (istToday in utils.ts).
 */

const IST_OFFSET_MS = 5.5 * 3600000;

/* ---------------- Desk: business-hours SLA ---------------- */

export interface BusinessHours {
  /** Hour of day work starts, IST (0-23). */
  startHour: number;
  /** Hour of day work ends, IST (1-24, > startHour). */
  endHour: number;
  /** Working weekdays, JS getDay() numbers (0=Sun .. 6=Sat). */
  workDays: number[];
}

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  startHour: 9, endHour: 18, workDays: [1, 2, 3, 4, 5, 6], // Mon-Sat
};

export function parseWorkDays(raw: unknown): number[] {
  const days = String(raw ?? "")
    .split(",").map((d) => Number(d.trim()))
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return days.length ? [...new Set(days)] : [...DEFAULT_BUSINESS_HOURS.workDays];
}

function istParts(ms: number) {
  const d = new Date(ms + IST_OFFSET_MS);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth(), day: d.getUTCDate(),
    dow: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60,
  };
}
function istDateKey(ms: number): string {
  const p = istParts(ms);
  return `${p.y}-${String(p.mo + 1).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
/** Epoch ms for an IST wall-clock time on the IST date containing `ms`. */
function istAt(ms: number, hour: number): number {
  const p = istParts(ms);
  return Date.UTC(p.y, p.mo, p.day, hour) - IST_OFFSET_MS;
}

/**
 * Add `hours` of *working* time to `startISO`, skipping non-working
 * days, hours outside [startHour,endHour) IST, and holiday dates
 * (YYYY-MM-DD, IST). Fractional hours supported. Falls back to
 * wall-clock addition when the config is degenerate, so an SLA due
 * date is always produced.
 */
export function addBusinessHours(
  startISO: string, hours: number,
  cfg: BusinessHours = DEFAULT_BUSINESS_HOURS,
  holidays: ReadonlySet<string> = new Set(),
): string {
  const start = new Date(startISO).getTime();
  if (!Number.isFinite(start) || !(hours > 0))
    return new Date(Number.isFinite(start) ? start : Date.now()).toISOString();
  const { startHour, endHour, workDays } = cfg;
  if (!(endHour > startHour) || workDays.length === 0)
    return new Date(start + hours * 3600000).toISOString();

  let remainingMin = hours * 60;
  let cursor = start;
  // Bound: even 8760 business hours at 1h/day resolves in < 4000 days.
  for (let guard = 0; guard < 20000; guard++) {
    const p = istParts(cursor);
    const isWorkDay = workDays.includes(p.dow) && !holidays.has(istDateKey(cursor));
    if (!isWorkDay || p.minutes >= endHour * 60) {
      cursor = istAt(cursor + 86400000, startHour); // next day, work start
      continue;
    }
    if (p.minutes < startHour * 60) {
      cursor = istAt(cursor, startHour);
      continue;
    }
    const availableMin = endHour * 60 - p.minutes;
    if (remainingMin <= availableMin)
      return new Date(cursor + remainingMin * 60000).toISOString();
    remainingMin -= availableMin;
    cursor = istAt(cursor + 86400000, startHour);
  }
  return new Date(start + hours * 3600000).toISOString();
}

/* ---------------- Desk: email-to-ticket threading ---------------- */

/** Subject tag agents/customers keep when replying: "[#YB-1a2b3c4d]". */
export function ticketRefTag(caseId: string): string {
  return `[#YB-${caseId.replace(/-/g, "").slice(0, 8).toLowerCase()}]`;
}

/** Extract the 8-hex ticket ref from a subject, or null. */
export function parseTicketRef(subject: string): string | null {
  const m = /\[#YB-([0-9a-f]{8})\]/i.exec(subject ?? "");
  return m ? m[1].toLowerCase() : null;
}

export function stripRePrefixes(subject: string): string {
  return String(subject ?? "")
    .replace(/^(\s*(re|fwd?|aw)\s*:\s*)+/i, "")
    .replace(/\[#YB-[0-9a-f]{8}\]/i, "")
    .trim();
}

/* ---------------- People: leave working days + org chart ---------------- */

/**
 * Chargeable leave days between two YYYY-MM-DD dates inclusive:
 * Sundays and workspace holidays are not charged (Saturday is a
 * working day for most Indian SMBs, matching DEFAULT_BUSINESS_HOURS).
 */
export function leaveWorkingDays(
  startDate: string, endDate: string,
  holidays: ReadonlySet<string> = new Set(),
): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  let days = 0;
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t);
    if (d.getUTCDay() === 0) continue; // Sunday
    if (holidays.has(d.toISOString().slice(0, 10))) continue;
    days++;
  }
  return days;
}

export function dateRangesOverlap(
  aStart: string, aEnd: string, bStart: string, bEnd: string,
): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

export interface OrgNode<T> { employee: T; children: OrgNode<T>[] }

/**
 * Real org-chart tree from employees.manager_id. Cycle-safe: a
 * manager cycle (or self-manager) makes those employees roots
 * instead of looping forever; every employee appears exactly once.
 */
export function buildOrgChart<T extends { id: string; manager_id?: string | null }>(
  employees: T[],
): OrgNode<T>[] {
  const byId = new Map(employees.map((e) => [e.id, e]));
  const parentOf = (e: T): string | null => {
    let cur: T | undefined = e;
    const seen = new Set<string>([e.id]);
    while (cur?.manager_id && byId.has(cur.manager_id)) {
      if (seen.has(cur.manager_id)) return null; // cycle -> root
      seen.add(cur.manager_id);
      cur = byId.get(cur.manager_id);
    }
    return e.manager_id && byId.has(e.manager_id) && e.manager_id !== e.id
      ? e.manager_id : null;
  };
  const nodes = new Map<string, OrgNode<T>>(
    employees.map((e) => [e.id, { employee: e, children: [] }]));
  const roots: OrgNode<T>[] = [];
  for (const e of employees) {
    const parent = parentOf(e);
    if (parent) nodes.get(parent)!.children.push(nodes.get(e.id)!);
    else roots.push(nodes.get(e.id)!);
  }
  return roots;
}

/* ---------------- Calendar: duration, conflicts, recurrence -------- */

export const DEFAULT_APPOINTMENT_MINUTES = 30;

export function appointmentEnd(startISO: string, durationMinutes?: number | null): string {
  const start = new Date(startISO).getTime();
  const mins = durationMinutes && durationMinutes > 0
    ? Math.min(durationMinutes, 24 * 60) : DEFAULT_APPOINTMENT_MINUTES;
  return new Date(start + mins * 60000).toISOString();
}

export interface AppointmentSlot {
  id: string; starts_at: string; ends_at?: string | null;
  status?: string | null; assignee_id?: string | null;
  customer_name?: string | null;
}

/**
 * Conflicts for a proposed slot. Only the same assignee can clash
 * (two staff may run parallel calendars); unassigned appointments
 * share one calendar, so they clash with each other. Cancelled /
 * no-show appointments never block.
 */
export function findAppointmentConflicts(
  existing: AppointmentSlot[],
  proposed: { startsAt: string; endsAt: string; assigneeId?: string | null; excludeId?: string },
): AppointmentSlot[] {
  const pStart = new Date(proposed.startsAt).getTime();
  const pEnd = new Date(proposed.endsAt).getTime();
  if (!Number.isFinite(pStart) || !Number.isFinite(pEnd) || pEnd <= pStart) return [];
  return existing.filter((a) => {
    if (a.id === proposed.excludeId) return false;
    if (a.status === "cancelled" || a.status === "no_show") return false;
    const sameCalendar = (a.assignee_id ?? null) === (proposed.assigneeId ?? null);
    if (!sameCalendar) return false;
    const aStart = new Date(a.starts_at).getTime();
    const aEnd = a.ends_at
      ? new Date(a.ends_at).getTime()
      : aStart + DEFAULT_APPOINTMENT_MINUTES * 60000;
    return aStart < pEnd && pStart < aEnd;
  });
}

export type Recurrence = "daily" | "weekly" | "monthly";

/**
 * Expand a recurring appointment into occurrence start times
 * (first occurrence included). Monthly clamps to the month's last
 * day (31 Jan -> 28 Feb). Count is capped at 52.
 */
export function expandRecurrence(
  startISO: string, recurrence: Recurrence | null | undefined, count: number,
): string[] {
  const start = new Date(startISO);
  if (!Number.isFinite(start.getTime())) return [];
  if (!recurrence) return [start.toISOString()];
  const n = Math.max(1, Math.min(52, Math.floor(count) || 1));
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(start);
    if (recurrence === "daily") d.setUTCDate(d.getUTCDate() + i);
    else if (recurrence === "weekly") d.setUTCDate(d.getUTCDate() + 7 * i);
    else {
      const day = start.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + i);
      const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(day, lastDay));
    }
    out.push(d.toISOString());
  }
  return out;
}

/* ---------------- Approvals: one-engine source mapping -------------- */

/** Source records that decide through the one approvals queue. */
export const APPROVAL_SOURCES = {
  leave_request: { kind: "leave", label: "Leave", table: "leave_requests" },
  expense_claim: { kind: "expense_claim", label: "Expense claim", table: "expense_claims" },
  time_entry: { kind: "timesheet", label: "Timesheet", table: "time_entries" },
  change_request: { kind: "change_request", label: "Change request", table: "change_requests" },
} as const;
export type ApprovalSourceType = keyof typeof APPROVAL_SOURCES;

/* ---------------- Wiki: rich-ish markdown-lite blocks --------------- */

export type WikiBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; items: { text: string; checked: boolean | null }[] }
  | { type: "quote"; text: string }
  | { type: "code"; text: string }
  | { type: "divider" };

/**
 * Parse wiki body into renderable blocks (# headings, - lists,
 * - [ ] checklists, > quotes, ``` code, --- divider). Inline
 * **bold**, `code` and [text](https://…) are rendered by the page
 * from the plain text — no raw HTML ever reaches the DOM.
 */
export function parseWikiBlocks(body: string | null | undefined): WikiBlock[] {
  const lines = String(body ?? "").split(/\r?\n/);
  const blocks: WikiBlock[] = [];
  let list: { text: string; checked: boolean | null }[] | null = null;
  let code: string[] | null = null;
  const flushList = () => {
    if (list?.length) blocks.push({ type: "list", items: list });
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (code) {
      if (line.trim().startsWith("```")) {
        blocks.push({ type: "code", text: code.join("\n") });
        code = null;
      } else code.push(raw);
      continue;
    }
    if (line.trim().startsWith("```")) { flushList(); code = []; continue; }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      flushList();
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2].trim(),
      });
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flushList(); blocks.push({ type: "divider" }); continue;
    }
    const item = /^\s*[-*]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (item) {
      (list ??= []).push({
        text: item[2].trim(),
        checked: item[1] === undefined ? null : item[1].toLowerCase() === "x",
      });
      continue;
    }
    flushList();
    if (/^\s*>\s?/.test(line)) {
      blocks.push({ type: "quote", text: line.replace(/^\s*>\s?/, "") });
    } else if (line.trim()) {
      blocks.push({ type: "paragraph", text: line.trim() });
    }
  }
  flushList();
  if (code) blocks.push({ type: "code", text: code.join("\n") });
  return blocks;
}

/** Inline segments for **bold**, `code`, [label](https://url). */
export type WikiInline =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string };

export function parseWikiInline(text: string): WikiInline[] {
  const out: WikiInline[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ type: "bold", text: m[1] });
    else if (m[2] !== undefined) out.push({ type: "code", text: m[2] });
    else out.push({ type: "link", text: m[3], href: m[4] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out.length ? out : [{ type: "text", text }];
}

/** Wiki search: every query word must appear in title/body/tags. */
export function wikiMatches(
  page: { title?: string | null; body?: string | null; tags?: string | null },
  query: string,
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${page.title ?? ""}\n${page.body ?? ""}\n${page.tags ?? ""}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}
