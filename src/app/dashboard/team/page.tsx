import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { Avatar } from "@/components/ui";
import { createInvite, removeMember, revokeInvite, resendInvite, changeMemberRole, transferOwnership } from "../actions";
import { isEmailConfigured } from "@/lib/email";
import { createCustomRole, assignCustomRole } from "../phase2-actions";
import { SubmitButton } from "@/components/submit-button";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy } from "@/lib/list-enhance";

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; q?: string; role?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const membersRes = await supabase
    .from("organization_members")
    .select("id, role, custom_role_id, created_at, profiles(id, full_name, email), custom_roles(name)")
    .eq("org_id", org.orgId)
    .order("created_at");
  const invitesRes = await supabase
    .from("organization_invites")
    .select("id, email, role, expires_at, created_at, revoked_at")
    .eq("org_id", org.orgId)
    .is("accepted_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  const members = membersRes.data;
  const [{ data: openTasks }, { data: openDeals }, { data: openCases }] = await Promise.all([
    supabase.from("tasks").select("owner_id").eq("org_id", org.orgId)
      .in("status", ["open", "in_progress"]).limit(1000),
    supabase.from("deals").select("owner_id, stage").eq("org_id", org.orgId).limit(1000),
    supabase.from("cases").select("owner_id").eq("org_id", org.orgId)
      .in("status", ["open", "in_progress"]).limit(1000),
  ]);
  const workload = new Map<string, { tasks: number; deals: number; cases: number }>();
  const bump = (id: string | null, key: "tasks" | "deals" | "cases") => {
    if (!id) return;
    const cur = workload.get(id) ?? { tasks: 0, deals: 0, cases: 0 };
    cur[key]++;
    workload.set(id, cur);
  };
  for (const t of openTasks ?? []) bump(t.owner_id, "tasks");
  for (const d of openDeals ?? []) {
    if (!/won|lost/i.test(d.stage)) bump(d.owner_id, "deals");
  }
  for (const c of openCases ?? []) bump(c.owner_id, "cases");
  const invites = (invitesRes.data ?? []).filter(
    (inv: { revoked_at?: string | null }) => !inv.revoked_at,
  );
  const { data: customRoles } = await supabase
    .from("custom_roles").select("id, name, permissions")
    .eq("org_id", org.orgId).order("name");
  const allMembers = members ?? [];
  const roleCounts = countBy(allMembers, (m) => m.role);
  const filteredMembers = filterByQuery(allMembers, params.q ?? "", (m) => {
    const p = m.profiles as unknown as { full_name: string | null; email: string } | null;
    return [p?.full_name, p?.email, m.role];
  }).filter((m) => !params.role || m.role === params.role);
  const canInvite = ["owner", "admin"].includes(org.role);
  const mailOk = isEmailConfigured();

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Team" sub={`${(members ?? []).length} members in ${org.orgName}. Roles control what people can see and do.`} />
      <DoneErrorBanner done={params.done} error={params.error} />
      {canInvite && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Invite a teammate</h2>
          <p className="mt-1 text-xs text-slate-500">
            An email invite goes out immediately. It works whether or not they
            already have an account — new users sign up with the invited email
            and land back on the invite to accept. Invites expire in 7 days.
          </p>
          {!mailOk && (
            <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
              Email isn&apos;t configured yet (RESEND_API_KEY / RESEND_FROM_EMAIL
              missing). Invites are created, but the secure link can only be
              delivered by email — configure Resend, then use Resend.
            </p>
          )}
          <form action={createInvite} className="mt-4 flex flex-wrap gap-3">
            <input name="email" type="email" required placeholder="teammate@company.com" className={`${inputCls} min-w-52 flex-1`} />
            <select name="role" className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none" defaultValue="rep">
              <option value="rep">Rep</option>
              <option value="manager">Manager</option>
              {org.role === "owner" && <option value="admin">Admin</option>}
              <option value="viewer">Viewer</option>
            </select>
            <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Send invite</button>
          </form>
          <p className="mt-2 text-xs text-slate-400">
            Strict roles: nobody can be invited as owner, and only the owner can
            invite admins.
          </p>
        </Card>
      )}

      {(invites ?? []).length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Pending invites ({(invites ?? []).length})</h2>
          <ul className="mt-3 space-y-2">
            {(invites ?? []).map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-3 text-sm">
                <span>
                  <span className="font-medium text-slate-900">{inv.email}</span>
                  <span className="text-slate-500"> · {inv.role}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  {canInvite && (
                    <>
                      <form action={resendInvite.bind(null, inv.id)}>
                        <button className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-white">Resend</button>
                      </form>
                      <form action={revokeInvite.bind(null, inv.id)}>
                        <button className="rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">Revoke</button>
                      </form>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-400">
            Invite links are emailed and stored hashed for security, so they
            cannot be shown again here — use Resend to send a fresh link.
          </p>
        </Card>
      )}

      {allMembers.length > 0 && (
        <ListToolbar action="/dashboard/team" q={params.q} placeholder="Search members by name or email…"
          filters={[{ name: "role", label: "Role", value: params.role, options: [...roleCounts].map(([r, n]) => ({ value: r, label: `${r} (${n})` })) }]}
          resultCount={filteredMembers.length} totalCount={allMembers.length} noun="members" />
      )}
      {allMembers.length === 0 ? (
        <Card><EmptyState icon="team" title="No team members" sub="Invite your first teammate above." /></Card>
      ) : filteredMembers.length === 0 ? (
        <NoResults noun="members" clearHref="/dashboard/team" />
      ) : (
        <Card className="divide-y divide-slate-100">
          {filteredMembers.map((m) => {
            const p = m.profiles as unknown as { full_name: string | null; email: string };
            return (
              <div key={m.id} className="flex items-center justify-between gap-4 px-5 py-4">
                <div className="flex items-center gap-3">
                  <Avatar name={p.full_name ?? p.email} />
                  <div>
                    <p className="text-sm font-medium text-slate-900">{p.full_name ?? "Teammate"}</p>
                    <p className="text-xs text-slate-500">{p.email}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={m.role === "owner" ? "violet" : m.role === "admin" ? "indigo" : "slate"}>{m.role}</Badge>
                  {(m as unknown as { custom_roles?: { name: string } | null }).custom_roles?.name && (
                    <Badge tone="cyan">{(m as unknown as { custom_roles?: { name: string } | null }).custom_roles!.name}</Badge>
                  )}
                  {canInvite && m.role !== "owner" && (
                    <form action={changeMemberRole.bind(null, m.id)} className="flex items-center gap-1">
                      <select name="role" defaultValue={m.role} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs outline-none">
                        <option value="rep">Rep</option>
                        <option value="manager">Manager</option>
                        {org.role === "owner" && <option value="admin">Admin</option>}
                        <option value="viewer">Viewer</option>
                      </select>
                      <button className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Change role</button>
                    </form>
                  )}
                  {org.role === "owner" && m.role !== "owner" && (
                    <form action={transferOwnership.bind(null, m.id)}>
                      <button className="rounded-lg border border-violet-200 px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50">Transfer ownership</button>
                    </form>
                  )}
                  {canInvite && m.role !== "owner" && (
                    <form action={removeMember.bind(null, m.id)}>
                      <button className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">Remove</button>
                    </form>
                  )}
                </div>
              </div>
            );
          })}
        </Card>
      )}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Role permissions (strict)</h2>
        <ul className="mt-3 space-y-1.5 text-sm text-slate-600">
          <li><b>Owner</b> — everything, including billing and renaming. Never removable, never granted by invite.</li>
          <li><b>Admin</b> — manage team (except owners/admins), workflows, products and billing. Invited by owner only.</li>
          <li><b>Manager</b> — edit and delete all records, manage workflows.</li>
          <li><b>Rep</b> — create records, edit only their own.</li>
          <li><b>Viewer</b> — read-only access.</li>
          <li>Every table enforces these rules again in Postgres RLS — the UI rules are not the only line of defense.</li>
        </ul>
      </Card>

      {canInvite && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Custom roles</h2>
          <p className="mt-1 text-xs text-slate-500">
            Per-app permissions on top of the standard roles — e.g. a support
            agent who edits Desk but only views Books. Apps set to
            &quot;No access&quot; are hidden from that member&apos;s navigation
            (owners/admins always keep full access). Record-level rules still
            come from the standard role + Postgres RLS.
          </p>
          {(customRoles ?? []).length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {(customRoles ?? []).map((r) => (
                <li key={r.id} className="rounded-xl bg-slate-50 px-4 py-2.5">
                  <b>{r.name}</b>{" "}
                  <span className="text-xs text-slate-500">
                    {Object.entries((r.permissions ?? {}) as Record<string, string>)
                      .map(([app, perm]) => `${app}: ${perm}`).join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <form action={createCustomRole} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Role name"><input name="name" required placeholder="Support agent" className={inputCls} /></Field>
            <div />
            {["crm", "books", "inventory", "desk", "projects", "people", "marketing", "analytics"].map((app) => (
              <Field key={app} label={app}>
                <select name={`perm_${app}`} className={inputCls} defaultValue="view">
                  <option value="none">No access</option>
                  <option value="view">View</option>
                  <option value="edit">Edit</option>
                </select>
              </Field>
            ))}
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Creating…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Create custom role
              </SubmitButton>
            </div>
          </form>
          {(customRoles ?? []).length > 0 && (
            <form action={assignCustomRole} className="mt-5 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
              <Field label="Member">
                <select name="member_id" className={inputCls}>
                  {(members ?? []).map((mem) => {
                    const prof = mem.profiles as unknown as { full_name: string | null; email: string } | null;
                    return <option key={mem.id} value={mem.id}>{prof?.full_name ?? prof?.email ?? mem.id}</option>;
                  })}
                </select>
              </Field>
              <Field label="Custom role">
                <select name="custom_role_id" className={inputCls} defaultValue="">
                  <option value="">Standard role only</option>
                  {(customRoles ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </Field>
              <div className="flex items-end">
                <SubmitButton pendingText="Assigning…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
                  Assign role
                </SubmitButton>
              </div>
            </form>
          )}
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Team workload</h2>
        <p className="mt-1 text-sm text-slate-500">Open work per member — balance before someone burns out.</p>
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {(members ?? []).map((m) => {
            const profile = m.profiles as unknown as { id: string; full_name: string | null; email: string } | null;
            const load = profile ? workload.get(profile.id) : undefined;
            const total = (load?.tasks ?? 0) + (load?.deals ?? 0) + (load?.cases ?? 0);
            return (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="font-medium text-slate-800">
                  {profile?.full_name ?? profile?.email ?? "Member"}
                </span>
                <span className="text-slate-500">
                  {load?.tasks ?? 0} tasks · {load?.deals ?? 0} deals · {load?.cases ?? 0} tickets ·{" "}
                  <b className={total >= 15 ? "text-red-600" : total >= 8 ? "text-amber-600" : "text-emerald-600"}>
                    {total} open
                  </b>
                </span>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}