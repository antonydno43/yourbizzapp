import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { UrbisPanel } from "@/components/urbis";
import { Card, Badge, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { ratingUrl } from "@/lib/rating";
import { autoAssignTickets, mergeTickets } from "../batch2-actions";
import { tagTicket } from "../batch3-actions";
import { addKbArticle } from "../batch4-actions";
import { sentimentOf } from "@/lib/quality";
import { SubmitButton } from "@/components/submit-button";
import { createCannedReply, deleteCannedReply } from "../phase-actions";
import { fmtDateTime } from "@/lib/utils";
import { createCase, updateCaseStatus } from "../actions";
import { bulkUpdateTickets } from "../service-work-actions";
import { TICKET_TYPES, CHANNELS, typeMeta, channelMeta, statusMeta, slaLabel } from "@/lib/desk";
import { EmbeddedOnPages } from "@/components/embedded-on-pages";
import { EMBED_SOURCES } from "@/lib/cross-app-embeds";

export default async function CasesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; dept?: string; q?: string; priority?: string; status?: string; done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const query = await searchParams;
  const supabase = await createClient();
  const [
    { data: cases }, { data: accounts }, { data: contacts }, { data: canned },
    { data: departments }, { data: views }, { data: members },
  ] = await Promise.all([
    supabase.from("cases").select("*, accounts(name), contacts(first_name, last_name)").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(300),
    supabase.from("accounts").select("id, name").eq("org_id", org.orgId).order("name"),
    supabase.from("contacts").select("id, first_name, last_name").eq("org_id", org.orgId).order("first_name"),
    supabase.from("canned_replies").select("*").eq("org_id", org.orgId).order("title"),
    supabase.from("departments").select("id, name").eq("org_id", org.orgId).order("name")
      .then((r) => r, () => ({ data: null })),
    supabase.from("case_views").select("id, name, filter").eq("org_id", org.orgId).order("name")
      .then((r) => r, () => ({ data: null })),
    supabase.from("organization_members")
      .select("profile_id, role, profiles(full_name, email)")
      .eq("org_id", org.orgId)
      .then((r) => r, () => ({ data: null })),
  ]);
  const memberName = new Map((members ?? []).map((m) => {
    const profile = m.profiles as unknown as
      { full_name?: string | null; email?: string | null } | null;
    return [m.profile_id, profile?.full_name || profile?.email || "Team member"];
  }));
  const allCases = cases ?? [];
  const archivedCount = allCases.filter((c) => c.archived_at).length;
  const all = query.view === "archived"
    ? allCases.filter((c) => c.archived_at)
    : allCases.filter((c) => !c.archived_at);
  const open = all.filter((c) => !["resolved", "closed"].includes(c.status));
  const breaching = open.filter((c) =>
    c.sla_due_at && new Date(c.sla_due_at).getTime() < Date.now());
  const unassigned = open.filter((c) => !c.owner_id);
  const scored = all.filter((c) => c.satisfaction_score);
  const csat = scored.length
    ? scored.reduce((sum, c) => sum + (c.satisfaction_score ?? 0), 0) / scored.length
    : null;
  const responded = all.filter((c) => c.first_response_at);
  const avgFrt = responded.length
    ? Math.round(responded.reduce((sum, c) => sum +
        (new Date(c.first_response_at).getTime() - new Date(c.created_at).getTime()) / 60000, 0)
        / responded.length)
    : null;

  const builtinViews = [
    { key: "all", label: `All (${all.length})` },
    { key: "mine", label: `Mine (${open.filter((c) => c.owner_id === org.userId).length})` },
    { key: "unassigned", label: `Unassigned (${unassigned.length})` },
    { key: "urgent", label: `Urgent (${open.filter((c) => c.priority === "urgent").length})` },
    { key: "breaching", label: `SLA breaching (${breaching.length})` },
    { key: "waiting", label: `Waiting (${all.filter((c) => c.status === "waiting").length})` },
    { key: "archived", label: `Archived (${archivedCount})` },
  ];
  const activeView = query.view ?? "all";
  const customView = (views ?? []).find((v) => v.id === activeView);
  let list = all;
  if (activeView === "mine") list = open.filter((c) => c.owner_id === org.userId);
  else if (activeView === "unassigned") list = unassigned;
  else if (activeView === "urgent") list = open.filter((c) => c.priority === "urgent");
  else if (activeView === "breaching") list = breaching;
  else if (activeView === "waiting") list = all.filter((c) => c.status === "waiting");
  else if (customView) {
    const f = (customView.filter ?? {}) as Record<string, string | boolean>;
    list = all.filter((c) =>
      (!f.status || c.status === f.status) &&
      (!f.priority || c.priority === f.priority) &&
      (!f.department_id || c.department_id === f.department_id) &&
      (f.assignee !== "me" || c.owner_id === org.userId) &&
      (f.assignee !== "unassigned" || !c.owner_id) &&
      (!f.breaching || breaching.some((b) => b.id === c.id)));
  }
  if (query.dept) list = list.filter((c) => c.department_id === query.dept);
  if (query.q) {
    const q = query.q.toLowerCase();
    list = list.filter((c) =>
      c.subject.toLowerCase().includes(q) ||
      String(c.description ?? "").toLowerCase().includes(q) ||
      String(c.tags ?? "").toLowerCase().includes(q));
  }
  if (query.priority) list = list.filter((c) => c.priority === query.priority);
  if (query.status) list = list.filter((c) => c.status === query.status);
  const deptName = new Map((departments ?? []).map((d) => [d.id, d.name]));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <DoneErrorBanner done={query.done} error={query.error} />
      <UrbisPanel compact />
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-violet-700 via-indigo-600 to-cyan-500 p-6 text-white shadow-lg shadow-indigo-600/20 sm:p-8">
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-white/10 blur-2xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-200">Desk</p>
            <h1 className="mt-1 text-3xl font-extrabold tracking-tight">Support tickets</h1>
            <p className="mt-1 text-sm text-indigo-100">
              Departments, SLA clocks, macros and a full conversation thread on every ticket.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href={`/kb/${org.orgSlug}`} target="_blank"
              className="rounded-xl bg-white/15 px-4 py-2.5 text-sm font-semibold text-white ring-1 ring-white/30 backdrop-blur transition hover:bg-white/25">
              🌐 Public help center: /kb/{org.orgSlug}
            </Link>
            <Link href="/dashboard/cases/settings"
              className="rounded-xl bg-white/15 px-4 py-2.5 text-sm font-semibold text-white ring-1 ring-white/30 backdrop-blur transition hover:bg-white/25">
              ⚙ Desk settings
            </Link>
          </div>
        </div>
        <div className="relative mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Open tickets", value: String(open.length), sub: `${unassigned.length} unassigned` },
            { label: "SLA breaching", value: String(breaching.length), sub: breaching.length ? "needs attention now" : "all inside SLA 🎉" },
            { label: "Avg first response", value: avgFrt === null ? "—" : avgFrt >= 60 ? `${(avgFrt / 60).toFixed(1)}h` : `${avgFrt}m`, sub: `${responded.length} responded` },
            { label: "CSAT", value: csat === null ? "—" : `★ ${csat.toFixed(1)}/5`, sub: `${scored.length} ratings` },
          ].map((stat) => (
            <div key={stat.label} className="rounded-2xl bg-white/10 p-4 ring-1 ring-white/20 backdrop-blur">
              <p className="text-[11px] font-bold uppercase tracking-widest text-indigo-200">{stat.label}</p>
              <p className="mt-1 text-2xl font-extrabold">{stat.value}</p>
              <p className="text-xs text-indigo-100">{stat.sub}</p>
            </div>
          ))}
        </div>
      </div>

      <EmbeddedOnPages supabase={supabase} orgId={org.orgId} orgSlug={org.orgSlug}
        blockTypes={EMBED_SOURCES.desk.blockTypes}
        note="Support sections on these pages show your published Desk help articles live, and tickets raised there land here. Edit articles in Desk; the page updates itself." />

      <div className="flex flex-wrap items-center gap-2">
        {builtinViews.map((v) => (
          <Link key={v.key} href={`/dashboard/cases?view=${v.key}`}
            className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
              activeView === v.key
                ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/25"
                : "border border-slate-300 bg-white text-slate-700 hover:border-indigo-300 hover:text-indigo-700"}`}>
            {v.label}
          </Link>
        ))}
        {(views ?? []).map((v) => (
          <Link key={v.id} href={`/dashboard/cases?view=${v.id}`}
            className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
              activeView === v.id
                ? "bg-cyan-600 text-white shadow-md shadow-cyan-600/25"
                : "border border-cyan-200 bg-cyan-50 text-cyan-800 hover:border-cyan-400"}`}>
            👁 {v.name}
          </Link>
        ))}
        <form method="get" className="ml-auto flex flex-wrap gap-2">
          <input type="hidden" name="view" value={activeView} />
          {query.dept && <input type="hidden" name="dept" value={query.dept} />}
          <input name="q" defaultValue={query.q ?? ""} placeholder="Search tickets…" aria-label="Search tickets"
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm" />
          <select name="priority" defaultValue={query.priority ?? ""} aria-label="Priority"
            className="rounded-full border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">Priority: all</option>
            {["urgent", "high", "medium", "low"].map((p) => (
              <option key={p} value={p}>{p} ({all.filter((c) => c.priority === p).length})</option>
            ))}
          </select>
          <select name="status" defaultValue={query.status ?? ""} aria-label="Status"
            className="rounded-full border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">Status: all</option>
            {[...new Set(all.map((c) => c.status))].sort().map((s) => (
              <option key={s} value={s}>{s.replace("_", " ")} ({all.filter((c) => c.status === s).length})</option>
            ))}
          </select>
          <button className="rounded-full bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Apply</button>
          {(query.q || query.priority || query.status) && (
            <Link href={`/dashboard/cases?view=${activeView}`} className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Clear</Link>
          )}
        </form>
      </div>
      <p role="status" className="text-xs text-slate-500">
        Showing {list.length} of {all.length} tickets in this workspace
        {(query.q || query.priority || query.status || query.dept) ? " matching your filters" : ""}.
      </p>

      {(departments ?? []).length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Link href={`/dashboard/cases?view=${activeView}`}
            className={`rounded-full px-3 py-1.5 text-xs font-bold ${!query.dept ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
            All departments
          </Link>
          {(departments ?? []).map((d) => (
            <Link key={d.id} href={`/dashboard/cases?view=${activeView}&dept=${d.id}`}
              className={`rounded-full px-3 py-1.5 text-xs font-bold ${query.dept === d.id ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
              {d.name} ({open.filter((c) => c.department_id === d.id).length})
            </Link>
          ))}
        </div>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New ticket</h2>
        <form action={createCase} className="mt-4 space-y-4">
          <Field label="Subject"><input name="subject" required placeholder="Login issue on dashboard" className={inputCls} /></Field>
          <Field label="Description"><textarea name="description" rows={2} placeholder="What's wrong?" className={inputCls} /></Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Priority">
              <select name="priority" className={inputCls} defaultValue="medium">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </Field>
            <Field label="Department">
              <select name="department_id" className={inputCls} defaultValue="">
                <option value="">No department</option>
                {(departments ?? []).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Type">
              <select name="ticket_type" className={inputCls} defaultValue="question">
                {TICKET_TYPES.map((t) => (
                  <option key={t.key} value={t.key}>{t.icon} {t.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Channel">
              <select name="channel" className={inputCls} defaultValue="manual">
                {CHANNELS.map((c) => (
                  <option key={c.key} value={c.key}>{c.icon} {c.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Account">
              <select name="account_id" className={inputCls} defaultValue="">
                <option value="">No account</option>
                {(accounts ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Contact">
              <select name="contact_id" className={inputCls} defaultValue="">
                <option value="">No contact</option>
                {(contacts ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
                ))}
              </select>
            </Field>
            <Field label="Customer email (for replies)">
              <input name="customer_email" type="email" placeholder="customer@example.com" className={inputCls} />
            </Field>
          </div>
          <SubmitButton pendingText="Creating…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
            Create ticket (SLA clock starts)
          </SubmitButton>
        </form>
      </Card>

      {list.length > 0 && (
        <form id="bulk-tickets" action={bulkUpdateTickets}
          className="flex flex-wrap items-end gap-2 rounded-2xl border border-slate-200 bg-white p-3">
          <span className="w-full text-xs font-bold uppercase tracking-wide text-slate-400">
            Bulk actions — tick tickets below, pick one action, apply
          </span>
          <select name="bulk_action" aria-label="Bulk action" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" defaultValue="status">
            <option value="status">Set status</option>
            <option value="priority">Set priority</option>
            <option value="assign">Assign to</option>
            <option value="tag">Add tag</option>
          </select>
          <select name="status" aria-label="Bulk status" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            {["open", "in_progress", "waiting", "resolved", "closed"].map((x) => (
              <option key={x} value={x}>{x.replace("_", " ")}</option>))}
          </select>
          <select name="priority" aria-label="Bulk priority" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            {["low", "medium", "high", "urgent"].map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <select name="assignee_id" aria-label="Bulk assignee" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">Unassign</option>
            {[...memberName.entries()].map(([id, name]) => (
              <option key={id} value={id}>{name}</option>))}
          </select>
          <input name="tag" placeholder="Tag" aria-label="Bulk tag"
            className="w-28 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          <SubmitButton pendingText="Applying…"
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700">
            Apply to ticked
          </SubmitButton>
        </form>
      )}
      {list.length === 0 ? (
        <Card><EmptyState icon="cases" title="No tickets in this view" sub="Great — nothing broken here. Try another view." /></Card>
      ) : (
        <Card className="divide-y divide-slate-100 overflow-hidden">
          {list.map((c) => {
            const sla = slaLabel(c.sla_due_at);
            const isOpen = !["resolved", "closed"].includes(c.status);
            return (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 transition hover:bg-indigo-50/40">
                <input type="checkbox" name="case_id" value={c.id} form="bulk-tickets"
                  aria-label={`Select ticket ${c.subject}`} className="h-4 w-4 shrink-0 rounded" />
                <div className="min-w-0 flex-1">
                  <Link href={`/dashboard/cases/${c.id}`}
                    className="text-sm font-semibold text-slate-900 hover:text-indigo-700">
                    {typeMeta(c.ticket_type).icon} {c.subject}
                  </Link>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    {channelMeta(c.channel).icon} {channelMeta(c.channel).label}
                    {c.department_id && deptName.get(c.department_id) ? ` · ${deptName.get(c.department_id)}` : ""}
                    {(c.accounts as unknown as { name: string } | null)?.name
                      ? ` · ${(c.accounts as unknown as { name: string }).name}` : ""}
                    {(c.contacts as unknown as { first_name: string; last_name: string } | null)
                      ? ` · ${(c.contacts as unknown as { first_name: string; last_name: string }).first_name} ${(c.contacts as unknown as { first_name: string; last_name: string }).last_name}`
                      : ""}
                    {" · "}{fmtDateTime(c.created_at)}
                    {!c.first_response_at && isOpen && (
                      <span className="ml-2 font-semibold text-amber-600">awaiting first response</span>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {isOpen && (
                    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                      sla.breached ? "bg-red-100 text-red-700"
                      : sla.soon ? "bg-amber-100 text-amber-800"
                      : "bg-emerald-50 text-emerald-700"}`}>
                      ⏱ {sla.text}
                    </span>
                  )}
                  <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${statusMeta(c.status).tone}`}>
                    {statusMeta(c.status).label}
                  </span>
                  <Badge tone={c.priority === "urgent" ? "red" : c.priority === "high" ? "amber" : "slate"}>{c.priority}</Badge>
                  {c.satisfaction_score ? (
                    <Badge tone="amber">★ {c.satisfaction_score}/5</Badge>
                  ) : !isOpen ? (
                    <a href={ratingUrl(c.id)} target="_blank" rel="noreferrer"
                      className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100">
                      Rating link
                    </a>
                  ) : null}
                  <form action={updateCaseStatus.bind(null, c.id, c.status === "open" ? "in_progress" : c.status === "in_progress" ? "resolved" : "closed")}>
                    <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      {c.status} →
                    </button>
                  </form>
                </div>
              </div>
            );
          })}
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Canned replies</h2>
        <p className="mt-1 text-xs text-slate-500">Reusable answers for common tickets — copy, paste, send.</p>
        {(canned ?? []).length > 0 && (
          <ul className="mt-3 space-y-2">
            {(canned ?? []).map((c) => (
              <li key={c.id} className="rounded-xl bg-slate-50 px-4 py-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <b>{c.title}</b>
                  <form action={deleteCannedReply.bind(null, c.id)}>
                    <button className="text-xs font-semibold text-red-600">Delete</button>
                  </form>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-slate-600">{c.body}</p>
              </li>
            ))}
          </ul>
        )}
        <form action={createCannedReply} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Title"><input name="title" required placeholder="Password reset steps" className={inputCls} /></Field>
          <Field label="Reply text"><input name="body" required placeholder="Hi! Please follow these steps…" className={inputCls} /></Field>
          <div className="sm:col-span-2">
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save canned reply
            </SubmitButton>
          </div>
        </form>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Auto-assign tickets</h2>
          <p className="mt-1 text-sm text-slate-500">
            Unassigned open tickets are distributed round-robin across your team.
          </p>
          <form action={autoAssignTickets} className="mt-4">
            <SubmitButton pendingText="Assigning…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Auto-assign unassigned tickets
            </SubmitButton>
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Merge duplicate tickets</h2>
          <form action={mergeTickets} className="mt-4 grid gap-3">
            <Field label="Keep this ticket">
              <select name="keep_id" className={inputCls}>
                {(cases ?? []).map((c) => <option key={c.id} value={c.id}>{c.subject}</option>)}
              </select>
            </Field>
            <Field label="Merge &amp; close this duplicate">
              <select name="merge_id" className={inputCls}>
                {(cases ?? []).map((c) => <option key={c.id} value={c.id}>{c.subject}</option>)}
              </select>
            </Field>
            <SubmitButton pendingText="Merging…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
              Merge tickets
            </SubmitButton>
          </form>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Ticket tags</h2>
          <form action={tagTicket} className="mt-4 grid gap-3">
            <Field label="Ticket">
              <select name="case_id" className={inputCls}>
                {(cases ?? []).map((c) => <option key={c.id} value={c.id}>{c.subject}</option>)}
              </select>
            </Field>
            <Field label="Tags (comma-separated)"><input name="tags" placeholder="billing, urgent, vip" className={inputCls} /></Field>
            <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
              Save tags
            </SubmitButton>
          </form>
          {(() => {
            const tagCount = new Map<string, number>();
            for (const c of cases ?? []) {
              const tags = (c as { tags?: string | null }).tags;
              if (!tags) continue;
              for (const t of tags.split(",").map((x) => x.trim()).filter(Boolean)) {
                tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
              }
            }
            return tagCount.size ? (
              <p className="mt-3 flex flex-wrap gap-1.5">
                {[...tagCount.entries()].map(([tag, count]) => (
                  <span key={tag} className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
                    {tag} · {count}
                  </span>
                ))}
              </p>
            ) : null;
          })()}
          <a href="/api/export?entity=cases"
            className="mt-4 inline-block rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            Export tickets + CSAT (CSV)
          </a>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Agent leaderboard</h2>
          {(() => {
            const byAgent = new Map<string, { resolved: number; csat: number[] }>();
            for (const c of cases ?? []) {
              const agent = (c as { owner_id?: string | null }).owner_id ?? "unassigned";
              const cur = byAgent.get(agent) ?? { resolved: 0, csat: [] };
              if (["resolved", "closed"].includes(c.status)) cur.resolved++;
              const score = (c as { satisfaction_score?: number | null }).satisfaction_score;
              if (score) cur.csat.push(score);
              byAgent.set(agent, cur);
            }
            return (
              <ul className="mt-3 divide-y divide-slate-100 text-sm">
                {[...byAgent.entries()]
                  .sort((a, b) => b[1].resolved - a[1].resolved)
                  .map(([agent, v]) => (
                    <li key={agent} className="flex justify-between py-2.5">
                      <span className="truncate text-slate-600">
                        {agent === "unassigned" ? "Unassigned" : memberName.get(agent) ?? "Former member"}
                      </span>
                      <span className="text-slate-700">
                        {v.resolved} resolved
                        {v.csat.length > 0 && (
                          <> · ★ {(v.csat.reduce((a, b) => a + b, 0) / v.csat.length).toFixed(1)}</>
                        )}
                      </span>
                    </li>
                  ))}
              </ul>
            );
          })()}
          <p className="mt-3 text-xs text-slate-400">
            Repeat-issue detection: tickets from the same customer with similar subjects
            surface via tags + merge. Support hours &amp; escalation live in Settings.
          </p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Knowledge base</h2>
          <form action={addKbArticle} className="mt-4 grid gap-3">
            <Field label="Category"><input name="category" placeholder="billing / delivery / returns" className={inputCls} /></Field>
            <Field label="Title"><input name="title" required placeholder="How to track my order" className={inputCls} /></Field>
            <Field label="Answer"><textarea name="body" rows={3} className={inputCls} /></Field>
            <SubmitButton pendingText="Publishing…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Publish article
            </SubmitButton>
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Sentiment watch</h2>
          {(() => {
            const negative = (cases ?? []).filter(
              (c) => sentimentOf(`${c.subject} ${c.description ?? ""}`) === "negative");
            const positive = (cases ?? []).filter(
              (c) => sentimentOf(`${c.subject} ${c.description ?? ""}`) === "positive");
            return (
              <div className="mt-3 space-y-2 text-sm text-slate-600">
                <p>😊 Positive tickets: <b>{positive.length}</b></p>
                <p className={negative.length ? "font-semibold text-red-600" : ""}>
                  😠 Negative tickets: <b>{negative.length}</b>
                  {negative[0] ? ` — handle first: ${negative[0].subject}` : ""}
                </p>
                <p className="text-xs text-slate-400">
                  Own-backend sentiment from ticket text. Smart reply: start from a
                  canned reply, personalise the first line.
                </p>
              </div>
            );
          })()}
        </Card>
      </div>
    </div>
  );
}