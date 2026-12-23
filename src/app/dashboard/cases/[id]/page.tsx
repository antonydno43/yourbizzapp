import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { fmtDateTime } from "@/lib/utils";
import { ratingUrl } from "@/lib/rating";
import { RecordFiles } from "@/components/record-files";
import {
  TICKET_TYPES, CHANNELS, STATUSES, typeMeta, channelMeta, statusMeta, slaLabel,
} from "@/lib/desk";
import {
  replyToCase, applyMacro, updateCaseFields, addCaseTime, createChildTicket,
} from "../../desk-actions";

export default async function TicketPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createClient();

  const { data: ticket } = await supabase.from("cases")
    .select("*, accounts(name), contacts(first_name, last_name, email, phone)")
    .eq("id", id).eq("org_id", org.orgId).single();
  if (!ticket) notFound();

  const [
    { data: messages }, { data: notes }, { data: macros }, { data: canned },
    { data: departments }, { data: members }, { data: children },
    { data: parent }, { data: history },
  ] = await Promise.all([
    supabase.from("case_messages").select("*")
      .eq("org_id", org.orgId).eq("case_id", id).order("created_at")
      .then((r) => r, () => ({ data: null })),
    supabase.from("notes").select("*")
      .eq("org_id", org.orgId).eq("related_type", "case").eq("related_id", id)
      .order("created_at"),
    supabase.from("macros").select("id, name, set_status, set_priority")
      .eq("org_id", org.orgId).order("name")
      .then((r) => r, () => ({ data: null })),
    supabase.from("canned_replies").select("id, title, body")
      .eq("org_id", org.orgId).order("title"),
    supabase.from("departments").select("id, name")
      .eq("org_id", org.orgId).order("name")
      .then((r) => r, () => ({ data: null })),
    supabase.from("organization_members")
      .select("profile_id, role, profiles(full_name, email)")
      .eq("org_id", org.orgId),
    supabase.from("cases").select("id, subject, status")
      .eq("org_id", org.orgId).eq("parent_id", id).order("created_at")
      .then((r) => r, () => ({ data: null })),
    ticket.parent_id
      ? supabase.from("cases").select("id, subject")
          .eq("id", ticket.parent_id).eq("org_id", org.orgId).maybeSingle()
          .then((r) => r, () => ({ data: null }))
      : Promise.resolve({ data: null }),
    ticket.contact_id
      ? supabase.from("cases").select("id, subject, status, created_at")
          .eq("org_id", org.orgId).eq("contact_id", ticket.contact_id)
          .neq("id", id).order("created_at", { ascending: false }).limit(5)
      : Promise.resolve({ data: null }),
  ]);

  const contact = ticket.contacts as unknown as
    { first_name: string; last_name: string; email?: string; phone?: string } | null;
  const account = ticket.accounts as unknown as { name: string } | null;
  const frtSla = slaLabel(ticket.first_response_due_at);
  const resSla = slaLabel(ticket.sla_due_at);
  const open = !["resolved", "closed"].includes(ticket.status);
  const thread = [
    ...(messages ?? []).map((m) => ({
      id: m.id, kind: m.kind as string, body: m.body as string,
      at: m.created_at as string, channel: m.channel as string,
    })),
    ...(notes ?? []).map((n) => ({
      id: n.id, kind: "internal", body: n.body as string,
      at: n.created_at as string, channel: "manual",
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div>
        <Link href="/dashboard/cases" className="text-sm font-medium text-indigo-600 hover:text-indigo-800">
          ← Desk queue
        </Link>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
          <h1 className="max-w-3xl text-2xl font-bold tracking-tight text-slate-900">
            {ticket.subject}
          </h1>
          <span className={`rounded-full px-3 py-1 text-sm font-bold ${statusMeta(ticket.status).tone}`}>
            {statusMeta(ticket.status).label}
          </span>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          {typeMeta(ticket.ticket_type).icon} {typeMeta(ticket.ticket_type).label}
          {" · "}{channelMeta(ticket.channel).icon} {channelMeta(ticket.channel).label}
          {account ? ` · 🏢 ${account.name}` : ""}
          {contact ? ` · 👤 ${contact.first_name} ${contact.last_name}` : ""}
          {ticket.customer_email ? ` · ${ticket.customer_email}` : ""}
          {" · opened "}{fmtDateTime(ticket.created_at)}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Badge tone={ticket.priority === "urgent" ? "red" : ticket.priority === "high" ? "amber" : "slate"}>
            {ticket.priority} priority
          </Badge>
          {ticket.tags && String(ticket.tags).split(",").map((t) => t.trim()).filter(Boolean)
            .map((tag) => <Badge key={tag} tone="indigo">{tag}</Badge>)}
          {ticket.satisfaction_score
            ? <Badge tone="amber">★ {ticket.satisfaction_score}/5 CSAT</Badge>
            : !open && (
              <a href={ratingUrl(ticket.id)} target="_blank" rel="noreferrer"
                className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100">
                ★ Rating link
              </a>
            )}
          {parent && (
            <Link href={`/dashboard/cases/${parent.id}`}
              className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700 hover:bg-violet-100">
              ↑ Parent: {parent.subject}
            </Link>
          )}
        </div>
      </div>

      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Conversation */}
        <div className="space-y-5 lg:col-span-2">
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Conversation</h2>
            {ticket.description && (
              <div className="mt-4 rounded-2xl rounded-tl-md bg-slate-100 px-4 py-3">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">
                  Customer · {fmtDateTime(ticket.created_at)}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{ticket.description}</p>
              </div>
            )}
            <div className="mt-4 space-y-3">
              {thread.map((m) => (
                <div key={m.id} className={
                  m.kind === "internal"
                    ? "rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3"
                    : m.kind === "customer"
                      ? "rounded-2xl rounded-tl-md bg-slate-100 px-4 py-3"
                      : "ml-8 rounded-2xl rounded-tr-md bg-gradient-to-br from-indigo-600 to-indigo-500 px-4 py-3 text-white shadow-sm shadow-indigo-600/20"
                }>
                  <p className={`text-xs font-bold uppercase tracking-wide ${
                    m.kind === "public" ? "text-indigo-200" : "text-slate-400"}`}>
                    {m.kind === "internal" ? "🔒 Internal note"
                      : m.kind === "customer" ? "Customer"
                      : `Agent reply · ${channelMeta(m.channel).label}`}
                    {" · "}{fmtDateTime(m.at)}
                  </p>
                  <p className={`mt-1 whitespace-pre-wrap text-sm ${
                    m.kind === "public" ? "text-white" : "text-slate-800"}`}>{m.body}</p>
                </div>
              ))}
              {thread.length === 0 && (
                <p className="text-sm text-slate-400">No replies yet — be the first response.</p>
              )}
            </div>

            <form action={replyToCase.bind(null, ticket.id)} className="mt-5 space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap gap-2">
                <label className="flex cursor-pointer items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-semibold text-indigo-800">
                  <input type="radio" name="kind" value="public" defaultChecked className="accent-indigo-600" />
                  Public reply
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-sm font-semibold text-amber-800">
                  <input type="radio" name="kind" value="internal" className="accent-amber-600" />
                  🔒 Internal note
                </label>
                {(canned ?? []).length > 0 && (
                  <select aria-label="Insert canned reply" className="ml-auto rounded-full border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    defaultValue=""
                    onChange={undefined}>
                    <option value="">Canned replies ({(canned ?? []).length}) — see below</option>
                    {(canned ?? []).map((c) => (
                      <option key={c.id} value={c.body}>{c.title}</option>
                    ))}
                  </select>
                )}
              </div>
              <textarea name="body" required rows={4} className={inputCls}
                placeholder="Write your reply… (public replies email the customer when Resend is configured)" />
              <div className="flex flex-wrap items-center gap-3">
                <SubmitButton pendingText="Posting…"
                  className="rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Post
                </SubmitButton>
                <label className="text-sm text-slate-500">
                  Then set status{" "}
                  <select name="new_status" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" defaultValue="">
                    <option value="">keep</option>
                    {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                </label>
              </div>
            </form>
            {(canned ?? []).length > 0 && (
              <details className="mt-3">
                <summary className="cursor-pointer text-xs font-semibold text-indigo-600">
                  Canned reply texts (copy into the box)
                </summary>
                <ul className="mt-2 space-y-2">
                  {(canned ?? []).map((c) => (
                    <li key={c.id} className="rounded-xl bg-slate-50 px-3 py-2 text-sm">
                      <b>{c.title}:</b> <span className="text-slate-600">{c.body}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Card>

          {(children ?? []).length > 0 && (
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">Child tickets</h2>
              <ul className="mt-3 space-y-2">
                {(children ?? []).map((child) => (
                  <li key={child.id}>
                    <Link href={`/dashboard/cases/${child.id}`}
                      className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5 text-sm hover:bg-indigo-50">
                      <span className="font-medium text-slate-800">{child.subject}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${statusMeta(child.status).tone}`}>
                        {statusMeta(child.status).label}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-5">
          <Card className="overflow-hidden">
            <div className="bg-gradient-to-r from-indigo-600 to-cyan-500 px-5 py-3 text-white">
              <h2 className="font-semibold">⏱ SLA</h2>
            </div>
            <div className="space-y-3 p-5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">First response</span>
                {ticket.first_response_at
                  ? <span className="font-bold text-emerald-600">
                      ✓ {Math.max(1, Math.round((new Date(ticket.first_response_at).getTime() -
                        new Date(ticket.created_at).getTime()) / 60000))}m
                    </span>
                  : <span className={`font-bold ${frtSla.breached ? "text-red-600" : frtSla.soon ? "text-amber-600" : "text-slate-700"}`}>
                      {frtSla.text}
                    </span>}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Resolution</span>
                {!open
                  ? <span className="font-bold text-emerald-600">✓ done</span>
                  : <span className={`font-bold ${resSla.breached ? "text-red-600" : resSla.soon ? "text-amber-600" : "text-slate-700"}`}>
                      {resSla.text}
                    </span>}
              </div>
              <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                <span className="text-slate-500">Time logged</span>
                <span className="font-bold text-slate-800">
                  {Math.floor((ticket.time_spent_minutes ?? 0) / 60)}h {(ticket.time_spent_minutes ?? 0) % 60}m
                </span>
              </div>
              <form action={addCaseTime.bind(null, ticket.id)} className="flex gap-2">
                <input name="minutes" type="number" min={1} defaultValue={15}
                  aria-label="Minutes" className={`${inputCls} w-24`} />
                <SubmitButton pendingText="…"
                  className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800">
                  Log minutes
                </SubmitButton>
              </form>
            </div>
          </Card>

          {(macros ?? []).length > 0 && (
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">⚡ Macros</h2>
              <p className="mt-1 text-xs text-slate-500">One click: reply + status/priority/tags.</p>
              <form action={applyMacro.bind(null, ticket.id)} className="mt-3 space-y-2">
                <select name="macro_id" required className={inputCls}>
                  {(macros ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}{m.set_status ? ` → ${m.set_status}` : ""}
                    </option>
                  ))}
                </select>
                <SubmitButton pendingText="Applying…"
                  className="w-full rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-700">
                  Apply macro
                </SubmitButton>
              </form>
            </Card>
          )}

          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Ticket fields</h2>
            <form action={updateCaseFields.bind(null, ticket.id)} className="mt-4 space-y-3">
              <Field label="Status">
                <select name="status" className={inputCls} defaultValue={ticket.status}>
                  {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Priority">
                  <select name="priority" className={inputCls} defaultValue={ticket.priority}>
                    {["low", "medium", "high", "urgent"].map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Type">
                  <select name="ticket_type" className={inputCls} defaultValue={ticket.ticket_type ?? "question"}>
                    {TICKET_TYPES.map((t) => (
                      <option key={t.key} value={t.key}>{t.icon} {t.label}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label="Department">
                <select name="department_id" className={inputCls} defaultValue={ticket.department_id ?? ""}>
                  <option value="">No department</option>
                  {(departments ?? []).map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Assignee">
                <select name="owner_id" className={inputCls} defaultValue={ticket.owner_id ?? ""}>
                  <option value="">Unassigned</option>
                  {(members ?? []).map((m) => {
                    const profile = m.profiles as unknown as
                      { full_name?: string; email?: string } | null;
                    return (
                      <option key={m.profile_id} value={m.profile_id}>
                        {profile?.full_name ?? profile?.email ?? m.profile_id} ({m.role})
                      </option>
                    );
                  })}
                </select>
              </Field>
              <Field label="Category">
                <input name="category" defaultValue={ticket.category ?? ""}
                  placeholder="billing / delivery / login" className={inputCls} />
              </Field>
              <SubmitButton pendingText="Saving…"
                className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Save fields
              </SubmitButton>
            </form>
          </Card>

          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">+ Child ticket</h2>
            <p className="mt-1 text-xs text-slate-500">
              Split work (e.g. refund + reship) while keeping the parent thread.
            </p>
            <form action={createChildTicket.bind(null, ticket.id)} className="mt-3 space-y-3">
              <input name="subject" required placeholder="Process refund for order #…" className={inputCls} />
              <SubmitButton pendingText="Creating…"
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                Create child ticket
              </SubmitButton>
            </form>
          </Card>

          {(history ?? []).length > 0 && (
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">Customer history</h2>
              <ul className="mt-3 space-y-2 text-sm">
                {(history ?? []).map((h) => (
                  <li key={h.id}>
                    <Link href={`/dashboard/cases/${h.id}`} className="hover:text-indigo-700">
                      <span className="font-medium text-slate-800">{h.subject}</span>
                      <span className="block text-xs text-slate-400">
                        {statusMeta(h.status).label} · {fmtDateTime(h.created_at)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      <RecordFiles orgId={org.orgId} relatedType="case" relatedId={ticket.id} back={`/dashboard/cases/${ticket.id}`} />
    </div>
  );
}
