import Link from "next/link";
import { Btn, Card, EmptyState, inputCls } from "@/components/ui";
import { isFiltered } from "@/lib/list-enhance";

/**
 * One search/filter/sort toolbar for every app list (server-rendered GET
 * form — no client JS, works with the existing ?done/?error banners).
 * Always states "Showing X of Y" so filtering a bounded fetch is never
 * mistaken for a whole-database search, and offers Clear whenever a
 * filter is active. Pair with <NoResults> so a search that matches
 * nothing never reads as "you have no records yet".
 */
export type ToolbarFilter = {
  name: string;
  label: string;
  value?: string;
  options: { value: string; label: string }[];
};

export function ListToolbar({
  action,
  q,
  placeholder,
  filters = [],
  sort,
  preserve = {},
  resultCount,
  totalCount,
  noun,
}: {
  /** List page path, e.g. "/dashboard/forms". */
  action: string;
  q?: string;
  placeholder: string;
  filters?: ToolbarFilter[];
  sort?: { value?: string; options: { value: string; label: string }[] };
  /** Params that must survive filtering (e.g. pipeline, month). */
  preserve?: Record<string, string | undefined>;
  resultCount: number;
  totalCount: number;
  noun: string;
}) {
  const active = isFiltered(q, ...filters.map((f) => f.value), sort?.value);
  const clearQs = new URLSearchParams(
    Object.entries(preserve).filter(([, v]) => v) as [string, string][],
  ).toString();
  const selectCls =
    "rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20";
  return (
    <div className="space-y-2">
      <form method="get" action={action} className="flex flex-wrap items-center gap-2">
        {Object.entries(preserve)
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
        <input
          name="q"
          defaultValue={q ?? ""}
          placeholder={placeholder}
          aria-label={placeholder}
          maxLength={80}
          className={`${inputCls} min-w-52 flex-1 sm:max-w-xs`}
        />
        {filters.map((f) => (
          <select
            key={f.name}
            name={f.name}
            defaultValue={f.value ?? ""}
            aria-label={f.label}
            className={selectCls}
          >
            <option value="">{f.label}: all</option>
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ))}
        {sort && (
          <select name="sort" defaultValue={sort.value ?? ""} aria-label="Sort by" className={selectCls}>
            {sort.options.map((o) => (
              <option key={o.value} value={o.value}>
                Sort: {o.label}
              </option>
            ))}
          </select>
        )}
        <button className="shrink-0 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-700">
          Apply
        </button>
        {active && (
          <Link
            href={`${action}${clearQs ? `?${clearQs}` : ""}`}
            className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Clear filters
          </Link>
        )}
      </form>
      <p role="status" className="text-xs text-slate-500">
        Showing {resultCount} of {totalCount} {noun}
        {active ? " matching your filters" : ""}
        {totalCount > 0 && resultCount === 0 ? " — try a different search or clear the filters." : ""}
      </p>
    </div>
  );
}

/** Empty state for "records exist, but none match" — never "none yet". */
export function NoResults({ noun, clearHref }: { noun: string; clearHref: string }) {
  return (
    <Card>
      <EmptyState
        icon="search"
        title={`No ${noun} match your filters`}
        sub="Nothing was deleted — the records are still here, they just do not match this search."
        action={<Btn href={clearHref} variant="secondary">Clear filters</Btn>}
      />
    </Card>
  );
}
