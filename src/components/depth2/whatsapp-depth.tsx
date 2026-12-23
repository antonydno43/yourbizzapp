import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { fmtDateTime } from "@/lib/utils";
import {
  replyWhatsApp, setConversationState, createQuickReply,
  createAutoReply, deleteAutoReply,
} from "@/app/dashboard/depth2-actions";

/** WhatsApp depth: shared team inbox (conversations grouped by phone,
 *  assignment, labels, resolve), quick replies, keyword auto-replies,
 *  broadcast delivery report. */
export async function WhatsAppDepth({
  orgId, selectedPhone,
}: {
  orgId: string; selectedPhone?: string;
}) {
  const supabase = await createClient();
  const [
    { data: messages }, { data: conversations },
    { data: quickReplies }, { data: autoReplies }, { data: members },
  ] = await Promise.all([
    supabase.from("whatsapp_messages").select("*").eq("org_id", orgId)
      .order("created_at", { ascending: false }).limit(500),
    supabase.from("whatsapp_conversations").select("*").eq("org_id", orgId)
      .order("last_message_at", { ascending: false }).limit(100)
      .then((r) => r, () => ({ data: null })),
    supabase.from("whatsapp_quick_replies").select("*").eq("org_id", orgId)
      .order("title").then((r) => r, () => ({ data: null })),
    supabase.from("whatsapp_auto_replies").select("*").eq("org_id", orgId)
      .order("keyword").then((r) => r, () => ({ data: null })),
    supabase.from("organization_members").select("profile_id, profiles(full_name, email)")
      .eq("org_id", orgId).limit(50).then((r) => r, () => ({ data: null })),
  ]);
  const byPhone = new Map<string, NonNullable<typeof messages>>();
  for (const m of messages ?? []) {
    const list = byPhone.get(m.to_phone) ?? [];
    list.push(m);
    byPhone.set(m.to_phone, list);
  }
  const convByPhone = new Map((conversations ?? []).map((c) => [c.phone, c]));
  const phones = [...byPhone.keys()].slice(0, 30);
  const selected = selectedPhone && byPhone.has(selectedPhone)
    ? selectedPhone : phones[0];
  const thread = selected ? [...(byPhone.get(selected) ?? [])].reverse() : [];
  const delivered = (messages ?? []).filter((m) =>
    m.direction === "outbound" && ["delivered", "read"].includes(m.status)).length;
  // Outbound only: inbound rows are stored as "read" (seen by the
  // team) and must not inflate the read-receipt rate.
  const read = (messages ?? []).filter((m) =>
    m.direction === "outbound" && m.status === "read").length;
  const outbound = (messages ?? []).filter((m) => m.direction === "outbound").length;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { label: "Conversations", value: String(byPhone.size), sub: `${(conversations ?? []).filter((c) => c.status === "open").length} open` },
          { label: "Delivered", value: outbound ? `${Math.round(delivered / outbound * 100)}%` : "—", sub: `${delivered}/${outbound} outbound` },
          { label: "Read", value: outbound ? `${Math.round(read / outbound * 100)}%` : "—", sub: `${read} read receipts` },
        ].map((stat) => (
          <div key={stat.label} className="rounded-3xl bg-gradient-to-br from-emerald-500 to-teal-600 p-5 text-white shadow-lg">
            <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">{stat.label}</p>
            <p className="mt-1 text-2xl font-extrabold">{stat.value}</p>
            <p className="text-xs text-white/85">{stat.sub}</p>
          </div>
        ))}
      </div>

      <Card className="overflow-hidden">
        <div className="bg-gradient-to-r from-emerald-600 to-teal-600 px-5 py-4 text-white">
          <h2 className="font-bold">💬 Shared team inbox</h2>
          <p className="text-sm text-white/85">One number, whole team — assign, label, resolve.</p>
        </div>
        {phones.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-400">
            No conversations yet — send a message or broadcast below; replies land here.
          </p>
        ) : (
          <div className="grid md:grid-cols-[280px_1fr]">
            <ul className="max-h-[520px] divide-y divide-slate-100 overflow-y-auto border-r border-slate-100">
              {phones.map((phone) => {
                const conv = convByPhone.get(phone);
                const last = byPhone.get(phone)?.[0];
                return (
                  <li key={phone}>
                    <Link href={`/dashboard/whatsapp?phone=${phone}`}
                      className={`block px-4 py-3 transition hover:bg-emerald-50 ${phone === selected ? "bg-emerald-50" : ""}`}>
                      <span className="flex items-center justify-between">
                        <span className="text-sm font-bold text-slate-900">+{phone}</span>
                        {conv && (
                          <Badge tone={conv.status === "resolved" ? "green" : "amber"}>
                            {conv.status}
                          </Badge>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-slate-500">
                        {last?.direction === "inbound" ? "↩ " : ""}{last?.body}
                      </span>
                      {conv?.labels && (
                        <span className="mt-1 inline-block rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-bold text-teal-800">
                          {conv.labels}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
            <div className="flex max-h-[520px] flex-col">
              <div className="flex-1 space-y-2 overflow-y-auto bg-[#e7dfd3]/40 px-4 py-4">
                {thread.map((m) => (
                  <div key={m.id} className={`flex ${m.direction === "outbound" ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${
                      m.direction === "outbound"
                        ? "rounded-br-md bg-[#d9fdd3] text-slate-900"
                        : "rounded-bl-md bg-white text-slate-900"}`}>
                      <p className="whitespace-pre-wrap">{m.body}</p>
                      <p className="mt-1 text-right text-[11px] text-slate-500">
                        {fmtDateTime(m.created_at)}
                        {m.direction === "outbound" && (
                          <> · {m.status === "read" ? "✓✓ read" : m.status === "delivered" ? "✓✓" : m.status}</>
                        )}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
              {selected && (
                <div className="space-y-2 border-t border-slate-100 bg-white px-4 py-3">
                  {(quickReplies ?? []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {(quickReplies ?? []).map((q) => (
                        <form key={q.id} action={replyWhatsApp}>
                          <input type="hidden" name="phone" value={selected} />
                          <input type="hidden" name="body" value={q.body} />
                          <button className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100">
                            ⚡ {q.title}
                          </button>
                        </form>
                      ))}
                    </div>
                  )}
                  <form action={replyWhatsApp} className="flex gap-2">
                    <input type="hidden" name="phone" value={selected} />
                    <input name="body" required placeholder="Type a reply…"
                      className="flex-1 rounded-full border border-slate-300 px-4 py-2.5 text-sm" />
                    <SubmitButton pendingText="Sending…"
                      className="rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700">
                      Send
                    </SubmitButton>
                  </form>
                  <form action={setConversationState} className="flex flex-wrap gap-2">
                    <input type="hidden" name="phone" value={selected} />
                    <select name="status" className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
                      defaultValue={convByPhone.get(selected)?.status ?? "open"}>
                      <option value="open">Open</option>
                      <option value="resolved">Resolved</option>
                    </select>
                    <select name="assignee_id" className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
                      defaultValue={convByPhone.get(selected)?.assignee_id ?? ""}>
                      <option value="">Keep current assignee</option>
                      {(members ?? []).map((m) => {
                        const profile = m.profiles as unknown as
                          { full_name: string | null; email: string } | null;
                        return (
                          <option key={m.profile_id} value={m.profile_id}>
                            {profile?.full_name || profile?.email || "Member"}
                          </option>
                        );
                      })}
                    </select>
                    <input name="labels" placeholder="labels: vip, refund"
                      defaultValue={convByPhone.get(selected)?.labels ?? ""}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" />
                    <button className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white">
                      Update
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">⚡ Quick replies</h2>
          <form action={createQuickReply} className="mt-3 space-y-3">
            <Field label="Title"><input name="title" required placeholder="Price list" className={inputCls} /></Field>
            <Field label="Message">
              <textarea name="body" required rows={2} className={inputCls}
                placeholder="Hi! Here is our latest price list…" />
            </Field>
            <SubmitButton pendingText="Saving…"
              className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
              Save quick reply
            </SubmitButton>
          </form>
          {(quickReplies ?? []).length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {(quickReplies ?? []).map((q) => (
                <li key={q.id} className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
                  {q.title}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">🤖 Keyword auto-replies</h2>
          <p className="mt-1 text-sm text-slate-500">
            Customer sends the keyword → instant reply, day or night.
          </p>
          <form action={createAutoReply} className="mt-3 space-y-3">
            <Field label="Keyword">
              <input name="keyword" required placeholder="price" className={inputCls} />
            </Field>
            <Field label="Auto-reply">
              <textarea name="reply" required rows={2} className={inputCls}
                placeholder="Our prices start at ₹499/month. Reply DEMO for a free demo!" />
            </Field>
            <SubmitButton pendingText="Saving…"
              className="rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-700">
              Save auto-reply
            </SubmitButton>
          </form>
          {(autoReplies ?? []).length > 0 && (
            <ul className="mt-3 space-y-1.5 text-sm">
              {(autoReplies ?? []).map((r) => (
                <li key={r.id} className="flex items-center justify-between rounded-lg bg-teal-50 px-3 py-2">
                  <span><b>{r.keyword}</b> → <span className="text-slate-600">{r.reply.slice(0, 60)}…</span></span>
                  <form action={deleteAutoReply}>
                    <input type="hidden" name="rule_id" value={r.id} />
                    <button className="text-xs font-semibold text-red-500">Delete</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
