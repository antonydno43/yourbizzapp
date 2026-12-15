"use client";

import Link from "next/link";
import { switchWorkspace } from "@/app/dashboard/actions";
import type { UserOrg } from "@/lib/org";

/** Switch between your own workspace and ones you were invited to. */
export function OrgSwitcher({ orgs, activeId }: { orgs: UserOrg[]; activeId: string }) {
  if (orgs.length <= 1) {
    return (
      <div className="border-b border-slate-100 px-5 py-3">
        <p className="truncate text-sm font-bold text-slate-900">{orgs[0]?.orgName ?? "Workspace"}</p>
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">
            {orgs[0]?.plan ?? "free"} plan · {orgs[0]?.role ?? ""}
          </p>
          <Link href="/onboarding" className="text-xs font-medium text-indigo-600 hover:text-indigo-800">
            + New workspace
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="border-b border-slate-100 px-5 py-3">
      <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Workspace
      </label>
      <select
        value={activeId}
        onChange={(e) => {
          if (e.target.value !== activeId) switchWorkspace(e.target.value).catch(() => {});
        }}
        className="w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm font-semibold text-slate-900 outline-none focus:border-indigo-500"
      >
        {orgs.map((o) => (
          <option key={o.orgId} value={o.orgId}>
            {o.orgName} ({o.role})
          </option>
        ))}
      </select>
      <div className="mt-1.5 flex items-center justify-between">
        <p className="text-xs text-slate-500">{orgs.length} workspaces</p>
        <Link href="/onboarding" className="text-xs font-medium text-indigo-600 hover:text-indigo-800">
          + New workspace
        </Link>
      </div>
    </div>
  );
}
