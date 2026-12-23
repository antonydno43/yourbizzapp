import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { WhatsAppDepth } from "@/components/depth2/whatsapp-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { sendWhatsAppMessage } from "../actions";
import { createWhatsAppTemplate, broadcastWhatsAppTemplate, deleteWhatsAppTemplate } from "../growth-actions";
import { SubmitButton } from "@/components/submit-button";
import { isWhatsAppConfigured } from "@/lib/whatsapp";
import { sendWhatsAppCatalogue } from "../batch2-actions";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy } from "@/lib/list-enhance";

export default async function WhatsAppPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; phone?: string; q?: string; direction?: string; status?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: messages } = await supabase
    .from("whatsapp_messages")
    .select("*")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  const configured = isWhatsAppConfigured();
  const { data: templates } = await supabase
    .from("whatsapp_templates")
    .select("*")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false });

  const allMessages = messages ?? [];
  const statusCounts = countBy(allMessages, (m) => m.status);
  const filteredMessages = filterByQuery(allMessages, params.q ?? "", (m) => [m.to_phone, m.body, m.template_name, m.status])
    .filter((m) => (!params.direction || m.direction === params.direction)
      && (!params.status || m.status === params.status));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="WhatsApp" sub="Send and track WhatsApp conversations from your CRM." />
      <WhatsAppDepth orgId={org.orgId} selectedPhone={params.phone} />
      {params.error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>}
      {params.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>}
      <form action={sendWhatsAppCatalogue}>
        <button className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
          Send product catalogue to opted-in contacts
        </button>
      </form>
      {!configured && (
        <Card className="border-amber-200 bg-amber-50 p-5">
          <h2 className="font-semibold text-amber-800">WhatsApp not connected yet</h2>
          <p className="mt-1 text-sm text-amber-700">
            Add <code className="rounded bg-white px-1.5 py-0.5 text-xs">WHATSAPP_TOKEN</code> and{" "}
            <code className="rounded bg-white px-1.5 py-0.5 text-xs">WHATSAPP_PHONE_NUMBER_ID</code> to your Vercel
            environment variables (Meta WhatsApp Business Cloud API). Until then, messages are saved as
            “queued” and nothing is lost.
          </p>
        </Card>
      )}
      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="p-5 lg:col-span-2">
          <h2 className="font-semibold text-slate-900">Send a message</h2>
          <form action={sendWhatsAppMessage} className="mt-4 space-y-4">
            <Field label="Phone (with country code)">
              <input name="to" required placeholder="919876543210" className={inputCls} />
            </Field>
            <Field label="Message">
              <textarea name="body" required rows={4} placeholder="Hi! Thanks for reaching out…" className={inputCls} />
            </Field>
            <p className="text-xs text-slate-400">
              Note: Meta requires a pre-approved template for the first message in 24 hours outside an
              active conversation. Use templates for cold outreach.
            </p>
            <button className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white hover:bg-emerald-700">
              Send via WhatsApp
            </button>
          </form>
        </Card>
        <div className="lg:col-span-3">
          <h2 className="mb-3 font-semibold text-slate-900">Message history</h2>
          {allMessages.length > 0 && (
            <div className="mb-3">
              <ListToolbar action="/dashboard/whatsapp" q={params.q} placeholder="Search messages by phone or text…"
                preserve={{ phone: params.phone }}
                filters={[
                  { name: "direction", label: "Direction", value: params.direction, options: [
                    { value: "outbound", label: "sent by us" }, { value: "inbound", label: "received" }] },
                  { name: "status", label: "Status", value: params.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s} (${n})` })) },
                ]}
                resultCount={filteredMessages.length} totalCount={allMessages.length} noun="messages" />
            </div>
          )}
          {allMessages.length === 0 ? (
            <Card><EmptyState icon="whatsapp" title="No messages yet" sub="Send your first WhatsApp from here or from any lead, contact or deal page." /></Card>
          ) : filteredMessages.length === 0 ? (
            <NoResults noun="messages" clearHref="/dashboard/whatsapp" />
          ) : (
            <Card className="divide-y divide-slate-100">
              {filteredMessages.map((m) => (
                <div key={m.id} className="flex items-start justify-between gap-4 px-5 py-4">
                  <div className="min-w-0">
                    <Badge tone={m.direction === "outbound" ? "green" : "blue"}>{m.direction}</Badge>
                    <span className="ml-2 text-sm font-medium text-slate-900">{m.to_phone}</span>
                    <p className="mt-1 text-sm text-slate-600">{m.body}</p>
                    {m.template_name && <p className="text-xs text-slate-400">Template: {m.template_name}</p>}
                  </div>
                  <div className="shrink-0 text-right">
                    <Badge tone={m.status === "sent" || m.status === "delivered" || m.status === "read" ? "green" : m.status === "failed" ? "red" : "amber"}>{m.status}</Badge>
                    <p className="mt-1 text-xs text-slate-400">{fmtDateTime(m.created_at)}</p>
                  </div>
                </div>
              ))}
            </Card>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="p-5 lg:col-span-2">
          <h2 className="font-semibold text-slate-900">Message templates</h2>
          <p className="mt-1 text-xs text-slate-500">
            Meta requires approved templates for first contact outside a 24-hour
            conversation. Create the same name in Meta Business Manager, then mark
            it approved here.
          </p>
          <form action={createWhatsAppTemplate} className="mt-4 space-y-3">
            <Field label="Template name (lowercase_with_underscores)">
              <input name="name" required placeholder="order_update" className={inputCls} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Category">
                <select name="category" className={inputCls} defaultValue="utility">
                  <option value="utility">Utility</option>
                  <option value="marketing">Marketing</option>
                  <option value="authentication">Authentication</option>
                </select>
              </Field>
              <Field label="Status">
                <select name="status" className={inputCls} defaultValue="draft">
                  <option value="draft">Draft</option>
                  <option value="approved">Approved by Meta</option>
                  <option value="rejected">Rejected</option>
                </select>
              </Field>
            </div>
            <Field label="Body">
              <textarea name="body" required rows={3} placeholder="Hi {{1}}! Your order {{2}} is confirmed." className={inputCls} />
            </Field>
            <SubmitButton pendingText="Saving…" className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
              Save template
            </SubmitButton>
          </form>
        </Card>

        <div className="lg:col-span-3">
          <h2 className="mb-3 font-semibold text-slate-900">Broadcast a template</h2>
          <p className="mb-3 text-xs text-slate-500">Broadcasts only go to leads/contacts who have WhatsApp opt-in ticked and a phone number — if nobody has opted in, 0 messages are sent.</p>
          {(templates ?? []).length === 0 ? (
            <Card><EmptyState icon="whatsapp" title="No templates yet" sub="Create a template, get it approved in Meta, then broadcast to leads or contacts." /></Card>
          ) : (
            <div className="space-y-3">
              {(templates ?? []).map((t) => (
                <Card key={t.id} className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{t.name}</p>
                      <p className="mt-0.5 text-sm text-slate-500">{t.body}</p>
                      <p className="mt-1 text-xs capitalize text-slate-400">{t.category} · {t.language}</p>
                    </div>
                    <Badge tone={t.status === "approved" ? "green" : t.status === "rejected" ? "red" : "amber"}>{t.status}</Badge>
                  </div>
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs font-semibold text-red-600">Delete template</summary>
                    <form action={deleteWhatsAppTemplate.bind(null, t.id)} className="mt-2">
                      <p className="text-sm text-slate-600">Are you sure? This deletes “{t.name}” here. If Meta approved it, delete it in Meta Business Manager too.</p>
                      <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, delete template</button>
                    </form>
                  </details>
                  {t.status === "approved" && (
                    <form action={broadcastWhatsAppTemplate} className="mt-3 flex flex-wrap gap-2">
                      <input type="hidden" name="template_id" value={t.id} />
                      <select name="audience" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium" defaultValue="leads">
                        <option value="leads">All leads with phone</option>
                        <option value="contacts">All contacts with phone</option>
                      </select>
                      <input name="template_params" placeholder="Values for {{1}}, {{2}}… separated by | (empty = first name for {{1}})"
                        title="Separate parameter values with | ; {{first_name}} merges per recipient"
                        className="min-w-56 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs" />
                      <SubmitButton pendingText="Broadcasting…" className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700">
                        Broadcast now
                      </SubmitButton>
                    </form>
                  )}
                </Card>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}