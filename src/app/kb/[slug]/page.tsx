import { createServiceClient } from "@/lib/supabase/server";
import { Logo } from "@/components/brand";

export const dynamic = "force-dynamic";

/** Public help center: /kb/<workspace-slug> — published KB articles,
 *  searchable, grouped by category (Zoho Desk help center style). */
export default async function HelpCenterPage({
  params, searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { slug } = await params;
  const query = await searchParams;
  let orgName = "Help center";
  let articles: { id: string; category: string; title: string; body: string | null }[] = [];
  try {
    const svc = await createServiceClient();
    const { data: org } = await svc.from("organizations")
      .select("id, name").eq("slug", slug).maybeSingle();
    if (org) {
      orgName = org.name;
      const { data } = await svc.from("kb_articles")
        .select("id, category, title, body")
        .eq("org_id", org.id).eq("published", true)
        .order("category").order("title").limit(200);
      articles = data ?? [];
    }
  } catch { /* help center unavailable */ }
  const q = (query.q ?? "").toLowerCase();
  const filtered = articles.filter((a) =>
    !q || a.title.toLowerCase().includes(q) ||
    String(a.body ?? "").toLowerCase().includes(q) ||
    a.category.toLowerCase().includes(q));
  const categories = [...new Set(filtered.map((a) => a.category))];

  return (
    <div className="min-h-full bg-slate-50">
      <div className="bg-gradient-to-br from-violet-700 via-indigo-600 to-cyan-500 px-4 py-14 text-center text-white">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <h1 className="text-3xl font-extrabold tracking-tight">{orgName} help center</h1>
        <p className="mt-2 text-indigo-100">Answers to common questions, instantly.</p>
        <form method="get" className="mx-auto mt-6 flex max-w-xl gap-2">
          <input name="q" defaultValue={query.q ?? ""} placeholder="Search help articles…"
            className="flex-1 rounded-2xl border-0 px-5 py-3.5 text-slate-900 shadow-lg outline-none ring-indigo-300 focus:ring-4" />
          <button className="rounded-2xl bg-slate-900 px-6 py-3.5 font-semibold text-white shadow-lg hover:bg-slate-800">
            Search
          </button>
        </form>
      </div>
      <div className="mx-auto max-w-3xl space-y-8 px-4 py-10">
        {categories.map((category) => (
          <section key={category}>
            <h2 className="text-sm font-bold uppercase tracking-widest text-slate-400">
              {category}
            </h2>
            <div className="mt-3 space-y-3">
              {filtered.filter((a) => a.category === category).map((a) => (
                <details key={a.id}
                  className="group rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm transition hover:border-indigo-300">
                  <summary className="cursor-pointer font-semibold text-slate-900 group-open:text-indigo-700">
                    {a.title}
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-600">
                    {a.body ?? ""}
                  </p>
                </details>
              ))}
            </div>
          </section>
        ))}
        {filtered.length === 0 && (
          <p className="rounded-2xl border border-dashed border-slate-300 bg-white px-5 py-10 text-center text-sm text-slate-500">
            No articles found{q ? ` for “${query.q}”` : " yet"}.
          </p>
        )}
        <p className="text-center text-xs text-slate-400">Powered by YourBizz Desk</p>
      </div>
    </div>
  );
}
