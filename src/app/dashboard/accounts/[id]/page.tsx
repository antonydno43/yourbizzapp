import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { Card, Badge, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDateTime, inrShort } from "@/lib/utils";
import { addNote, deleteAccount, updateAccount } from "../../actions";
import { CustomFieldsCard } from "@/components/custom-fields-card";

export default async function AccountDetailPage({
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
  const { data: account } = await supabase
    .from("accounts")
    .select("*")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single();
  if (!account) notFound();
  const [{ data: contacts }, { data: deals }, { data: notes }] = await Promise.all([
    supabase.from("contacts").select("id, first_name, last_name, email, title").eq("org_id", org.orgId).eq("account_id", id),
    supabase.from("deals").select("id, title, stage, amount_paise").eq("org_id", org.orgId).eq("account_id", id).order("created_at", { ascending: false }),
    supabase.from("notes").select("*").eq("org_id", org.orgId).eq("related_type", "account").eq("related_id", id).order("created_at", { ascending: false }).limit(20),
  ]);
  const totalValue = (deals ?? []).reduce((s, d) => s + d.amount_paise, 0);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <Link href="/dashboard/accounts" className="text-sm font-medium text-indigo-600 hover:text-indigo-800">← All accounts</Link>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">{account.name}</h1>
        <p className="mt-1 text-sm text-slate-500">
          {account.industry ?? "—"} · {account.website ?? "—"} · {account.phone ?? "—"} · {account.billing_city ?? ""} {account.billing_country ?? ""}
        </p>
        <div className="mt-2 flex gap-2">
          <Badge tone={account.type === "customer" ? "green" : "slate"}>{account.type}</Badge>
          <Badge tone="indigo">{inrShort(totalValue)} in deals</Badge>
        </div>
      </div>
      <DoneErrorBanner done={query.done} error={query.error} />
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Edit account</h2>
        <form action={updateAccount.bind(null, account.id)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Name"><input name="name" required defaultValue={account.name} className={inputCls} /></Field>
          <Field label="Type">
            <select name="type" defaultValue={account.type} className={inputCls}>
              {["customer", "prospect", "partner", "vendor"].map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </Field>
          <Field label="Industry"><input name="industry" defaultValue={account.industry ?? ""} className={inputCls} /></Field>
          <Field label="Website"><input name="website" defaultValue={account.website ?? ""} className={inputCls} /></Field>
          <Field label="Phone"><input name="phone" defaultValue={account.phone ?? ""} className={inputCls} /></Field>
          <Field label="Billing city"><input name="billing_city" defaultValue={account.billing_city ?? ""} className={inputCls} /></Field>
          <Field label="Billing country"><input name="billing_country" defaultValue={account.billing_country ?? ""} className={inputCls} /></Field>
          <div className="flex items-end"><button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save account</button></div>
        </form>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Contacts</h2>
          {(contacts ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No contacts linked.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(contacts ?? []).map((c) => (
                <li key={c.id}>
                  <Link href={`/dashboard/contacts/${c.id}`} className="block rounded-xl bg-slate-50 px-3 py-2.5 text-sm transition hover:bg-indigo-50">
                    <span className="font-medium text-slate-900">{c.first_name} {c.last_name}</span>
                    <span className="block text-xs text-slate-500">{c.title ?? ""} · {c.email ?? ""}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <h2 className="mt-6 font-semibold text-slate-900">Deals</h2>
          {(deals ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No deals for this account.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(deals ?? []).map((d) => (
                <li key={d.id}>
                  <Link href={`/dashboard/deals/${d.id}`} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 text-sm transition hover:bg-indigo-50">
                    <span className="font-medium text-slate-900">{d.title} <span className="text-slate-500">· {d.stage}</span></span>
                    <span className="font-bold">{inrShort(d.amount_paise)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <div className="space-y-6">
          <CustomFieldsCard orgId={org.orgId} entity="account" recordId={account.id} values={account.custom_values as Record<string, unknown> | null} />
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Notes</h2>
          {(notes ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No notes yet.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(notes ?? []).map((n) => (
                <li key={n.id} className="rounded-xl bg-amber-50 px-4 py-3 text-sm">📝 {n.body}<span className="block text-xs text-slate-400">{fmtDateTime(n.created_at)}</span></li>
              ))}
            </ul>
          )}
          <form action={addNote} className="mt-4 flex gap-2">
            <input type="hidden" name="related_type" value="account" />
            <input type="hidden" name="related_id" value={account.id} />
            <input name="body" required placeholder="Add a private note…" className={`${inputCls} flex-1`} />
            <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Add</button>
          </form>
          <details className="mt-6 border-t border-slate-100 pt-4">
            <summary className="cursor-pointer rounded-xl bg-red-600 px-4 py-2 text-center text-sm font-semibold text-white hover:bg-red-700">Delete account</summary>
            <form action={deleteAccount.bind(null, account.id)} className="mt-3">
              <p className="text-sm text-slate-600">Are you sure? This permanently deletes {account.name}. Linked contacts/deals stay, unlinked.</p>
              <button className="mt-2 rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800">Yes, delete account</button>
            </form>
          </details>
        </Card>
        </div>
      </div>
    </div>
  );
}
