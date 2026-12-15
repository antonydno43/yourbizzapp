import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { saveView, deleteView } from "@/app/dashboard/growth-actions";

/** Saved views for any list entity (leads/contacts/accounts/deals). */
export async function SavedViewsBar({
  orgId,
  userId,
  entity,
  currentQuery,
}: {
  orgId: string;
  userId: string;
  entity: "leads" | "contacts" | "accounts" | "deals";
  currentQuery: string;
}) {
  const supabase = await createClient();
  const { data: views } = await supabase
    .from("saved_views")
    .select("id, name, query")
    .eq("org_id", orgId)
    .eq("profile_id", userId)
    .eq("entity", entity)
    .order("created_at");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Views</span>
      <Link href={`/dashboard/${entity}`} className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
        All
      </Link>
      {(views ?? []).map((v) => (
        <span key={v.id} className="flex items-center gap-1 rounded-full bg-indigo-50 py-1 pl-3 pr-1.5 text-xs font-medium text-indigo-800">
          <Link href={`/dashboard/${entity}${v.query ? `?${v.query}` : ""}`}>{v.name}</Link>
          <form action={deleteView.bind(null, v.id, entity)}>
            <button aria-label={`Delete view ${v.name}`} className="rounded-full px-1 text-indigo-400 hover:text-red-600">×</button>
          </form>
        </span>
      ))}
      <form action={saveView} className="flex items-center gap-1.5">
        <input type="hidden" name="entity" value={entity} />
        <input type="hidden" name="query" value={currentQuery} />
        <input name="name" required placeholder="Save current filter as…" className="w-44 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-indigo-500" />
        <button className="rounded-full bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">Save view</button>
      </form>
    </div>
  );
}
