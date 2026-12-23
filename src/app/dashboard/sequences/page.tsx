import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls } from "@/components/ui";
import { enrollmentStatusLabel } from "@/lib/crm-lifecycle";
import { createSequence, enrollInSequence, toggleSequence, updateSequence } from "../growth-actions";
import { SubmitButton } from "@/components/submit-button";
import { JustCreatedBadge } from "@/components/urbis";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy } from "@/lib/list-enhance";

/**
 * Email sequences (drip campaigns): timed steps sent by the daily
 * cron through Resend, always respecting unsubscribe suppression.
 */
export default async function SequencesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; highlight?: string; created?: string; updated?: string; q?: string; status?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const [{ data: sequences }, { data: enrollments }, { count: suppressed }] =
    await Promise.all([
      supabase
        .from("sequences")
        .select("*, sequence_steps(id, position, delay_days, subject, body), sequence_enrollments(id, status)")
        .eq("org_id", org.orgId)
        .order("created_at", { ascending: false }),
      supabase
        .from("sequence_enrollments")
        .select("*, sequences(name)")
        .eq("org_id", org.orgId)
        .order("created_at", { ascending: false })
        .limit(20),
      supabase
        .from("email_suppressions")
        .select("id", { count: "exact", head: true })
        .eq("org_id", org.orgId),
    ]);
  // step_kind arrives with the CRM-depth migration; read it
  // separately so a pre-migration workspace still lists sequences.
  const { data: stepKinds } = await supabase.from("sequence_steps")
    .select("id, step_kind")
    .in("sequence_id", (sequences ?? []).map((s) => s.id))
    .then((r) => r, () => ({ data: null }));
  const kindByStepId = new Map(
    ((stepKinds ?? []) as { id: string; step_kind?: string }[])
      .map((r) => [r.id, r.step_kind ?? "email"]));

  const allSequences = sequences ?? [];
  const statusCounts = countBy(allSequences, (s) => s.status);
  const filteredSequences = filterByQuery(allSequences, params.q ?? "", (s) => [s.name, s.status])
    .filter((s) => !params.status || s.status === params.status);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title="Cadences & sequences"
        sub="Multi-channel follow-up: email steps send themselves, call / WhatsApp / task steps land in Tasks on the day — like Zoho Cadences."
      />
      {params.error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>}
      {params.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>}

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="p-5 lg:col-span-3">
          <h2 className="font-semibold text-slate-900">New sequence</h2>
          <form action={createSequence} className="mt-4 space-y-4">
            <Field label="Sequence name">
              <input name="name" required placeholder="New lead welcome series" className={inputCls} />
            </Field>
            {[0, 1, 2].map((i) => (
              <fieldset key={i} className="rounded-2xl border border-slate-200 p-4">
                <legend className="px-1 text-xs font-bold uppercase tracking-widest text-slate-400">
                  Step {i + 1}
                </legend>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Channel">
                    <select name={`kind_${i}`} className={inputCls} defaultValue="email">
                      <option value="email">✉️ Email (auto-send)</option>
                      <option value="call">📞 Call task</option>
                      <option value="whatsapp">💬 WhatsApp task</option>
                      <option value="task">✅ General task</option>
                    </select>
                  </Field>
                  <Field label="After (days)">
                    <input name={`delay_${i}`} type="number" min={0} max={365} defaultValue={i === 0 ? 0 : i * 3} className={inputCls} />
                  </Field>
                  <div className="sm:col-span-2">
                    <Field label="Subject">
                      <input name={`subject_${i}`} placeholder={i === 0 ? "Welcome to {{company}}! / Call to qualify" : "Following up"} className={inputCls} />
                    </Field>
                  </div>
                </div>
                <div className="mt-3">
                  <Field label="Body (use {{name}} for their name)">
                    <textarea name={`body_${i}`} rows={3} placeholder={"Hi {{name}},\n\nThanks for reaching out…"} className={inputCls} />
                  </Field>
                </div>
              </fieldset>
            ))}
            <SubmitButton pendingText="Creating…" className="rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 hover:bg-indigo-700">
              Create sequence
            </SubmitButton>
          </form>
        </Card>

        <div className="space-y-6 lg:col-span-2">
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Enroll someone</h2>
            <form action={enrollInSequence} className="mt-4 space-y-3">
              <Field label="Sequence">
                <select name="sequence_id" required className={inputCls}>
                  {(sequences ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Name">
                <input name="name" placeholder="Priya Sharma" className={inputCls} />
              </Field>
              <Field label="Email">
                <input name="email" type="email" required placeholder="priya@acme.com" className={inputCls} />
              </Field>
              <SubmitButton pendingText="Enrolling…" className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                Enroll
              </SubmitButton>
            </form>
            <p className="mt-3 text-xs text-slate-400">
              {suppressed ?? 0} unsubscribed addresses are blocked from all sequences.
            </p>
          </Card>

          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Recent enrollments</h2>
            {(enrollments ?? []).length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">Nobody enrolled yet.</p>
            ) : (
              <ul className="mt-3 space-y-2 text-sm">
                {(enrollments ?? []).map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-slate-700">
                      {e.lead_id || e.contact_id ? (
                        <Link
                          href={e.lead_id
                            ? `/dashboard/leads/${e.lead_id}`
                            : `/dashboard/contacts/${e.contact_id}`}
                          className="font-medium text-indigo-700 hover:underline"
                        >
                          {e.email}
                        </Link>
                      ) : e.email}
                      <span className="text-slate-400">
                        {" "}· {(e.sequences as unknown as { name: string } | null)?.name ?? ""}
                      </span>
                    </span>
                    <Badge tone={e.status === "active" ? "green" : e.status === "stopped" ? "amber" : "slate"}>
                      {enrollmentStatusLabel(e)} · step {e.current_step + 1}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {allSequences.length > 0 && (
        <ListToolbar action="/dashboard/sequences" q={params.q} placeholder="Search sequences by name…"
          filters={[{ name: "status", label: "Status", value: params.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s} (${n})` })) }]}
          resultCount={filteredSequences.length} totalCount={allSequences.length} noun="sequences" />
      )}
      {allSequences.length === 0 ? (
        <Card>
          <EmptyState icon="email" title="No sequences yet" sub="Create your first welcome or follow-up series above." />
        </Card>
      ) : filteredSequences.length === 0 ? (
        <NoResults noun="sequences" clearHref="/dashboard/sequences" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {filteredSequences.map((s) => {
            const stepRows = [...((s.sequence_steps as unknown as { id: string; position: number; delay_days: number; subject: string; body: string; step_kind?: string }[] | null) ?? [])]
              .sort((a, b) => a.position - b.position);
            const steps = stepRows.length;
            const enrolled = (s.sequence_enrollments as unknown as { status: string }[] | null) ?? [];
            return (
              <Card key={s.id} className={`p-5 ${params.highlight === s.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                <div data-urbis-highlight={s.id} className="flex items-start justify-between gap-3">
                  <h3 className="flex flex-wrap items-center gap-2 font-bold text-slate-900">{s.name}{params.highlight === s.id && <JustCreatedBadge updated={params.updated === "1"} />}</h3>
                  <Badge tone={s.status === "active" ? "green" : "slate"}>{s.status}</Badge>
                </div>
                <p className="mt-1 text-sm text-slate-500">
                  {steps} steps · {enrolled.filter((e) => e.status === "active").length} active ·{" "}
                  {enrolled.filter((e) => e.status === "completed").length} completed
                </p>
                <form action={toggleSequence.bind(null, s.id, s.status)} className="mt-3">
                  <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    {s.status === "active" ? "Pause" : "Resume"}
                  </button>
                </form>
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs font-semibold text-indigo-700">Edit sequence</summary>
                  <form action={updateSequence.bind(null, s.id)} className="mt-3 grid gap-3">
                    <Field label="Sequence name"><input name="name" required defaultValue={s.name} className={inputCls} /></Field>
                    {stepRows.map((step, i) => (
                      <fieldset key={step.id} className="rounded-2xl border border-slate-200 p-3">
                        <legend className="px-1 text-xs font-bold uppercase tracking-widest text-slate-400">Step {i + 1}</legend>
                        <input type="hidden" name="step_id" value={step.id} />
                        <div className="grid gap-2 sm:grid-cols-2">
                          <Field label="Channel">
                            <select name={`kind_${step.id}`} defaultValue={kindByStepId.get(step.id) ?? "email"} className={inputCls}>
                              <option value="email">Email</option><option value="call">Call task</option>
                              <option value="whatsapp">WhatsApp task</option><option value="task">General task</option>
                            </select>
                          </Field>
                          <Field label="After (days)"><input name={`delay_${step.id}`} type="number" min={0} max={365} defaultValue={step.delay_days} className={inputCls} /></Field>
                        </div>
                        <Field label="Subject"><input name={`subject_${step.id}`} required defaultValue={step.subject} className={inputCls} /></Field>
                        <Field label="Body"><textarea name={`body_${step.id}`} required rows={3} defaultValue={step.body} className={inputCls} /></Field>
                      </fieldset>
                    ))}
                    <p className="text-xs text-slate-400">Editing steps changes what enrolled people receive next. To add or remove steps, create a new sequence so enrollments never skip or repeat a step.</p>
                    <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save sequence</button>
                  </form>
                </details>
              </Card>
            );
          })}
        </div>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Sequence performance</h2>
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {(sequences ?? []).map((seq) => {
            // Counts from the sequence's own enrollments (embedded),
            // not the latest-20 recent list matched by name (audit S5).
            const enrolled = (seq.sequence_enrollments as unknown as
              { status: string }[] | null) ?? [];
            const active = enrolled.filter((e) => e.status === "active").length;
            const done = enrolled.filter((e) => e.status === "completed").length;
            const unsub = enrolled.filter((e) => e.status === "unsubscribed").length;
            const replied = enrolled.filter((e) => e.status === "stopped").length;
            return (
              <li key={seq.id} className="flex flex-wrap justify-between gap-2 py-2.5">
                <span className="font-medium text-slate-800">{seq.name}</span>
                <span className="text-slate-500">
                  {enrolled.length} enrolled · {active} active · {done} completed · {replied} stopped on reply · {unsub} unsubscribed
                  {suppressed ? ` · ${suppressed} suppressed overall` : ""}
                </span>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}