import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, DoneErrorBanner } from "@/components/ui";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery } from "@/lib/list-enhance";
import { fmtDateTime } from "@/lib/utils";
import { markNotificationsRead } from "../suite-actions";
import { SubmitButton } from "@/components/submit-button";

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; q?: string; state?: string }> }) {
  const params = await searchParams;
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
  const allItems = items ?? [];
  const unread = allItems.filter((n) => !n.is_read).length;
  const filteredItems = filterByQuery(allItems, params.q ?? "", (n) => [n.title, n.body])
    .filter((n) => !params.state || (params.state === "unread" ? !n.is_read : n.is_read));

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

      <DoneErrorBanner done={params.done} error={params.error} />
      {allItems.length > 0 && (
        <ListToolbar action="/dashboard/notifications" q={params.q} placeholder="Search notifications…"
          filters={[{ name: "state", label: "State", value: params.state, options: [
            { value: "unread", label: `unread (${unread})` },
            { value: "read", label: `read (${allItems.length - unread})` },
          ] }]}
          resultCount={filteredItems.length} totalCount={allItems.length} noun="notifications" />
      )}
      {allItems.length === 0 ? (
        <EmptyState
          icon="bell"
          title="No notifications yet"
          sub="Form submissions, invites and workspace events will land here."
        />
      ) : filteredItems.length === 0 ? (
        <NoResults noun="notifications" clearHref="/dashboard/notifications" />
      ) : (
        <Card className="divide-y divide-slate-100 p-2">
          {filteredItems.map((n) => {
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
