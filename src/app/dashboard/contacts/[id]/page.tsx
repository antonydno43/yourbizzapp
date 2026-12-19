import Link from "next/link";
import { CustomFieldsCard } from "@/components/custom-fields-card";
import { Customer360Card } from "@/components/customer-360";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { fmtDateTime, inrShort } from "@/lib/utils";
import { addNote, deleteContact, sendWhatsAppMessage, sendRecordEmail } from "../../actions";
import { startChurnPlaybook } from "../../batch2-actions";

export default async function ContactDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const supabase = await createClient();
  const { data: contact } = await supabase
    .from("contacts")
    .select("*, accounts(name)")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single();
  if (!contact) notFound();
  const [{ data: deals }, { data: notes }, { data: activities }] = await Promise.all([
    supabase.from("deals").select("id, title, stage, amount_paise").eq("org_id", org.orgId).eq("contact_id", id).order("created_at", { ascending: false }),
    supabase.from("notes").select("*").eq("org_id", org.orgId).eq("related_type", "contact").eq("related_id", id).order("created_at", { ascending: false }).limit(20),
    supabase.from("activities").select("*").eq("org_id", org.orgId).eq("related_type", "contact").eq("related_id", id).order("created_at", { ascending: false }).limit(20),
  ]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <Link href="/dashboard/contacts" className="text-sm font-medium text-indigo-600 hover:text-indigo-800">← All contacts</Link>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">{contact.first_name} {contact.last_name}</h1>
        <p className="mt-1 text-sm text-slate-500">
          {contact.title ?? "No title"} · {(contact.accounts as unknown as { name: string } | null)?.name ?? "No account"} · {contact.email ?? ""} {contact.phone ?? ""}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Badge tone={contact.lifecycle_stage === "customer" ? "green" : "indigo"}>{contact.lifecycle_stage}</Badge>
          <form action={startChurnPlaybook.bind(null, contact.id)}>
            <button className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100">
              Start churn save playbook
            </button>
          </form>
        </div>
      </div>
      {(() => {
        const dealList = deals ?? [];
        const wonValue = dealList
          .filter((d) => /won/i.test(d.stage))
          .reduce((sum, d) => sum + d.amount_paise, 0);
        const openDeals = dealList.filter((d) => !/won|lost/i.test(d.stage)).length;
        const lastTouch = (activities ?? [])[0]?.created_at as string | undefined;
        const stats: [string, string][] = [
          ["Lifetime value (won)", wonValue > 0 ? inrShort(wonValue) : "—"],
          ["Open deals", String(openDeals)],
          ["Total deals", String(dealList.length)],
          ["Last touch", lastTouch ? fmtDateTime(lastTouch) : "No activity yet"],
        ];
        return (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {stats.map(([label, value]) => (
              <Card key={label} className="p-4">
                <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400">{label}</p>
                <p className="mt-1 truncate text-lg font-extrabold text-slate-900">{value}</p>
              </Card>
            ))}
          </div>
        );
      })()}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Deals</h2>
            {(deals ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No deals for this contact yet.</p>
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
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Timeline</h2>
            {(notes ?? []).length === 0 && (activities ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No activity yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {(notes ?? []).map((n) => (
                  <li key={n.id} className="rounded-xl bg-amber-50 px-4 py-3 text-sm">📝 {n.body}<span className="block text-xs text-slate-400">{fmtDateTime(n.created_at)}</span></li>
                ))}
                {(activities ?? []).map((a) => (
                  <li key={a.id} className="rounded-xl bg-slate-50 px-4 py-3 text-sm"><Badge tone="slate">{a.kind}</Badge> <span className="ml-1 font-medium">{a.subject}</span><span className="block text-xs text-slate-400">{fmtDateTime(a.created_at)}</span></li>
                ))}
              </ul>
            )}
            <form action={addNote} className="mt-4 flex gap-2">
              <input type="hidden" name="related_type" value="contact" />
              <input type="hidden" name="related_id" value={contact.id} />
              <input name="body" required placeholder="Add a private note…" className={`${inputCls} flex-1`} />
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Add</button>
            </form>
          </Card>
        </div>
        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Reach out</h2>
            <form action={sendWhatsAppMessage} className="mt-4 space-y-3">
              <input type="hidden" name="related_type" value="contact" />
              <input type="hidden" name="related_id" value={contact.id} />
              <input type="hidden" name="to" value={contact.phone ?? ""} />
              <Field label="WhatsApp message"><textarea name="body" required rows={3} placeholder="Hi!" className={inputCls} /></Field>
              <button className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">Send WhatsApp</button>
            </form>
            <form action={sendRecordEmail} className="mt-5 space-y-3 border-t border-slate-100 pt-4">
              <input type="hidden" name="related_type" value="contact" />
              <input type="hidden" name="related_id" value={contact.id} />
              <input type="hidden" name="to" value={contact.email ?? ""} />
              <Field label="Email subject"><input name="subject" required className={inputCls} /></Field>
              <Field label="Email body"><textarea name="body" required rows={3} className={inputCls} /></Field>
              <button className="w-full rounded-xl border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Send email</button>
            </form>
          </Card>
          <CustomFieldsCard orgId={org.orgId} entity="contact" recordId={contact.id} values={contact.custom_values as Record<string, unknown> | null} />
          <Card className="p-5">
            <h2 className="font-semibold text-red-700">Danger zone</h2>
            <form action={deleteContact.bind(null, contact.id)} className="mt-3">
              <button className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">Delete contact</button>
            </form>
          </Card>
        </div>
      </div>
      <Customer360Card org={org} kind="contact" id={contact.id} />
    </div>
  );
}
