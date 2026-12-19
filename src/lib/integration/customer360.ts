/**
 * Customer 360 assembly — pure (Phase 4, spec §11 + §18.11).
 *
 * Takes rows already fetched org-scoped + permission-filtered by the
 * server shell and builds one profile: identity, per-app sections and
 * a merged timeline where every entry carries its source link, so an
 * Urbis answer can cite exactly where each fact came from.
 */

export interface SourceLink {
  label: string;
  href: string;
}

export interface TimelineEntry {
  at: string;
  app: string;
  title: string;
  detail?: string;
  source: SourceLink;
}

export interface Customer360 {
  kind: "lead" | "contact" | "account";
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  status: string | null;
  source: SourceLink;
  sections: {
    deals: { id: string; title: string; stage: string; amount_paise: number; href: string }[];
    quotes: { id: string; status: string; href: string }[];
    invoices: { id: string; number: string; status: string; total_paise: number; href: string }[];
    tickets: { id: string; subject: string; status: string; href: string }[];
    tasks: { id: string; title: string; status: string; due_at: string | null; href: string }[];
    submissions: { id: string; form_id: string; href: string }[];
  };
  totals: {
    openDealPaise: number;
    invoicedPaise: number;
    outstandingPaise: number;
    openTickets: number;
    openTasks: number;
  };
  timeline: TimelineEntry[];
}

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" && v ? v : null);
const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);

export function assembleCustomer360(input: {
  kind: Customer360["kind"];
  identity: Row;
  deals?: Row[];
  quotes?: Row[];
  invoices?: Row[];
  tickets?: Row[];
  tasks?: Row[];
  submissions?: Row[];
  activities?: Row[];
  notes?: Row[];
}): Customer360 {
  const id = String(input.identity.id);
  const name =
    input.kind === "account"
      ? String(input.identity.name ?? "Account")
      : `${input.identity.first_name ?? ""} ${input.identity.last_name ?? ""}`.trim() ||
        "Customer";
  const baseHref =
    input.kind === "lead"
      ? `/dashboard/leads/${id}`
      : input.kind === "contact"
        ? `/dashboard/contacts/${id}`
        : `/dashboard/accounts/${id}`;

  const deals = (input.deals ?? []).map((d) => ({
    id: String(d.id), title: String(d.title ?? "Deal"),
    stage: String(d.stage ?? ""), amount_paise: n(d.amount_paise),
    href: `/dashboard/deals/${d.id}`,
  }));
  const quotes = (input.quotes ?? []).map((q) => ({
    id: String(q.id), status: String(q.status ?? "draft"),
    href: `/dashboard/quotes/${q.id}`,
  }));
  const invoices = (input.invoices ?? []).map((i) => ({
    id: String(i.id), number: String(i.number ?? "Invoice"),
    status: String(i.status ?? "draft"), total_paise: n(i.total_paise),
    href: `/dashboard/books/${i.id}`,
  }));
  const tickets = (input.tickets ?? []).map((t) => ({
    id: String(t.id), subject: String(t.subject ?? "Ticket"),
    status: String(t.status ?? "open"), href: `/dashboard/cases/${t.id}`,
  }));
  const tasks = (input.tasks ?? []).map((t) => ({
    id: String(t.id), title: String(t.title ?? "Task"),
    status: String(t.status ?? "open"), due_at: s(t.due_at),
    href: "/dashboard/tasks",
  }));
  const submissions = (input.submissions ?? []).map((f) => ({
    id: String(f.id), form_id: String(f.form_id ?? ""),
    href: f.form_id ? `/dashboard/forms/${f.form_id}/responses` : "/dashboard/forms",
  }));

  const timeline: TimelineEntry[] = [];
  const push = (
    rows: Row[] | undefined,
    app: string,
    title: (r: Row) => string,
    href: (r: Row) => string,
    detail?: (r: Row) => string | undefined
  ) => {
    for (const r of rows ?? []) {
      const at = s(r.created_at);
      if (!at) continue;
      timeline.push({
        at, app, title: title(r), detail: detail?.(r),
        source: { label: `${app} record`, href: href(r) },
      });
    }
  };
  push(input.deals, "CRM", (d) => `Deal: ${d.title ?? ""}`,
    (d) => `/dashboard/deals/${d.id}`, (d) => `Stage ${d.stage ?? ""}`);
  push(input.quotes, "Quotes", () => "Quote created",
    (q) => `/dashboard/quotes/${q.id}`, (q) => `Status ${q.status ?? "draft"}`);
  push(input.invoices, "Books", (i) => `Invoice ${i.number ?? ""}`,
    (i) => `/dashboard/books/${i.id}`, (i) => `Status ${i.status ?? "draft"}`);
  push(input.tickets, "Desk", (t) => `Ticket: ${t.subject ?? ""}`,
    (t) => `/dashboard/cases/${t.id}`, (t) => `Status ${t.status ?? "open"}`);
  push(input.tasks, "CRM", (t) => `Task: ${t.title ?? ""}`,
    () => "/dashboard/tasks", (t) => `Status ${t.status ?? "open"}`);
  push(input.submissions, "Forms", () => "Form submitted",
    (f) => (f.form_id ? `/dashboard/forms/${f.form_id}/responses` : "/dashboard/forms"));
  push(input.activities, "CRM", (a) => String(a.subject ?? "Activity"),
    () => baseHref, (a) => s(a.body) ?? undefined);
  push(input.notes, "CRM", () => "Note added", () => baseHref,
    (r) => s(r.body)?.slice(0, 140) ?? undefined);
  timeline.sort((a, b) => (a.at < b.at ? 1 : -1));

  const closed = /won|lost/i;
  return {
    kind: input.kind,
    id,
    name,
    email: s(input.identity.email),
    phone: s(input.identity.phone),
    company:
      input.kind === "account" ? name : s(input.identity.company),
    status: s(input.identity.status) ?? s(input.identity.lifecycle_stage) ??
      s(input.identity.type),
    source: { label: `${input.kind} record`, href: baseHref },
    sections: { deals, quotes, invoices, tickets, tasks, submissions },
    totals: {
      openDealPaise: deals
        .filter((d) => !closed.test(d.stage))
        .reduce((sum, d) => sum + d.amount_paise, 0),
      invoicedPaise: invoices
        .filter((i) => i.status !== "cancelled")
        .reduce((sum, i) => sum + i.total_paise, 0),
      outstandingPaise: (input.invoices ?? [])
        .filter((i) => ["sent", "overdue"].includes(String(i.status)))
        .reduce((sum, i) => sum + Math.max(0, n(i.total_paise) - n(i.amount_paid_paise)), 0),
      openTickets: tickets.filter((t) => !["resolved", "closed"].includes(t.status)).length,
      openTasks: tasks.filter((t) => t.status === "open" || t.status === "in_progress").length,
    },
    timeline: timeline.slice(0, 50),
  };
}
