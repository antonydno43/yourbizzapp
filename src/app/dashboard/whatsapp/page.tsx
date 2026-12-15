import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { sendWhatsAppMessage } from "../actions";
import { isWhatsAppConfigured } from "@/lib/whatsapp";

export default async function WhatsAppPage() {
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

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="WhatsApp" sub="Send and track WhatsApp conversations from your CRM." />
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
          {(messages ?? []).length === 0 ? (
            <Card><EmptyState icon="whatsapp" title="No messages yet" sub="Send your first WhatsApp from here or from any lead, contact or deal page." /></Card>
          ) : (
            <Card className="divide-y divide-slate-100">
              {(messages ?? []).map((m) => (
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
    </div>
  );
}
