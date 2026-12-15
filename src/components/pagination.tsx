import Link from "next/link";

/** Server-rendered pagination preserving existing query params. */
export function Pagination({
  basePath,
  page,
  pageSize,
  total,
  params = {},
}: {
  basePath: string;
  page: number;
  pageSize: number;
  total: number;
  params?: Record<string, string | undefined>;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const href = (p: number) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v) as [string, string][]
    );
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return `${basePath}${s ? `?${s}` : ""}`;
  };
  const btn =
    "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50";
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center gap-2">
      {page > 1 && <Link href={href(page - 1)} className={btn}>← Prev</Link>}
      <span className="text-xs text-slate-500">
        Page {page} of {pages} · {total.toLocaleString("en-IN")} records
      </span>
      {page < pages && <Link href={href(page + 1)} className={btn}>Next →</Link>}
    </nav>
  );
}

export function pageParams(
  raw: string | undefined,
  pageSize = 50
): { page: number; from: number; to: number; pageSize: number } {
  const page = Math.max(1, Math.min(10000, Math.trunc(Number(raw)) || 1));
  return { page, from: (page - 1) * pageSize, to: page * pageSize - 1, pageSize };
}
