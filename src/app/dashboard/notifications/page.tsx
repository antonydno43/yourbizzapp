import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { markNotificationsRead } from "../suite-actions";
import { SubmitButton } from "@/components/submit-button";

export default async function NotificationsPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: items } = await supabase
    .from("notifications")
    .select("id, title, body, link, is_read, created_at")
    .eq("org_id", org.orgId)
    .eq("profile_id", org.userId)
    .order("created_at", { ascending: false })
    .limit(50);
  const unread = (items ?? []).filter((n) => !n.is_read).length;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <PageHeader
          title="Notifications"
          sub={unread > 0 ? `${unread} unread in ${org.orgName}.` : "You are all caught up."}
        />
        {unread > 0 && (
          <form action={markNotificationsRead}>
            <SubmitButton
              pendingText="Marking…"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Mark all read
            </SubmitButton>
          </form>
        )}
      </div>

      {(items ?? []).length === 0 ? (
        <EmptyState
          icon="bell"
          title="No notifications yet"
          sub="Form submissions, invites and workspace events will land here."
        />
      ) : (
        <Card className="divide-y divide-slate-100 p-2">
          {(items ?? []).map((n) => {
            const row = (
              <div className={`rounded-xl px-4 py-3 ${n.is_read ? "" : "bg-indigo-50/60"}`}>
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                  {n.title}
                  {!n.is_read && <Badge tone="indigo">new</Badge>}
                </p>
                {n.body && <p className="mt-0.5 text-sm text-slate-600">{n.body}</p>}
                <p className="mt-1 text-xs text-slate-400">{fmtDateTime(n.created_at)}</p>
              </div>
            );
            return n.link ? (
              <Link key={n.id} href={n.link} className="block hover:opacity-90">
                {row}
              </Link>
            ) : (
              <div key={n.id}>{row}</div>
            );
          })}
        </Card>
      )}
    </div>
  );
}
