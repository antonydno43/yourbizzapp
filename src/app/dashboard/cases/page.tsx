import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls } from "@/components/ui";
import { ratingUrl } from "@/lib/rating";
import { createCannedReply, deleteCannedReply } from "../phase-actions";
import { SubmitButton } from "@/components/submit-button";
import { fmtDateTime } from "@/lib/utils";
import { createCase, updateCaseStatus } from "../actions";

export default async function CasesPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: cases }, { data: accounts }, { data: contacts }, { data: canned }] = await Promise.all([
    supabase.from("cases").select("*, accounts(name), contacts(first_name, last_name)").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(100),
    supabase.from("accounts").select("id, name").eq("org_id", org.orgId).order("name"),
    supabase.from("contacts").select("id, first_name, last_name").eq("org_id", org.orgId).order("first_name"),
      supabase.from("canned_replies").select("*").eq("org_id", org.orgId).order("title"),
  ]);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Cases" sub="Support tickets linked to accounts and contacts." />
      {(() => {
        const scored = (cases ?? []).filter(
          (c) => (c as { satisfaction_score?: number | null }).satisfaction_score);
        if (scored.length === 0) return null;
        const avg = scored.reduce(
          (sum, c) => sum + ((c as { satisfaction_score?: number }).satisfaction_score ?? 0), 0
        ) / scored.length;
        return (
          <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
            Customer satisfaction: <b>{avg.toFixed(1)} / 5</b> from {scored.length} rated ticket{scored.length === 1 ? "" : "s"}
          </p>
        );
      })()}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New case</h2>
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
          </div>
          <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Create case</button>
        </form>
      </Card>
      {(cases ?? []).length === 0 ? (
        <Card><EmptyState icon="cases" title="No cases yet" sub="Great — nothing broken. When it is, log it here." /></Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {(cases ?? []).map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">{c.subject}</p>
                <p className="truncate text-xs text-slate-500">
                  {(c.accounts as unknown as { name: string } | null)?.name ?? ""}{" "}
                  {(c.contacts as unknown as { first_name: string; last_name: string } | null)
                    ? `· ${(c.contacts as unknown as { first_name: string; last_name: string }).first_name} ${(c.contacts as unknown as { first_name: string; last_name: string }).last_name} · `
                    : ""}
                  {fmtDateTime(c.created_at)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge tone={c.priority === "urgent" ? "red" : c.priority === "high" ? "amber" : "slate"}>{c.priority}</Badge>
                {(c as { satisfaction_score?: number | null }).satisfaction_score ? (
                  <Badge tone="amber">★ {(c as { satisfaction_score?: number }).satisfaction_score}/5</Badge>
                ) : (c.status === "resolved" || c.status === "closed") ? (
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
          ))}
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
    </div>
  );
}