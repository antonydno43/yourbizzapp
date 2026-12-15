import Link from "next/link";
import { Logo } from "@/components/brand";
import { createServiceClient } from "@/lib/supabase/server";
import { voteRoadmap, suggestRoadmap } from "@/app/dashboard/batch2-actions";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Roadmap — YourBizz",
  description: "What we are building next, voted by the businesses who use YourBizz.",
};

const SEED = [
  { title: "Google Calendar two-way sync", status: "planned" },
  { title: "IndiaMART / JustDial lead capture", status: "planned" },
  { title: "Visual workflow builder", status: "planned" },
  { title: "Per-workspace WhatsApp numbers", status: "building" },
];

export default async function RoadmapPage({
  searchParams,
}: {
  searchParams: Promise<{ voted?: string }>;
}) {
  const query = await searchParams;
  let items: { id: string; title: string; votes: number; status: string }[] = [];
  try {
    const svc = await createServiceClient();
    const { data } = await svc.from("roadmap_items")
      .select("id, title, votes, status")
      .order("votes", { ascending: false }).limit(50);
    items = data ?? [];
  } catch { /* seed display below */ }

  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <nav className="flex gap-4 text-sm font-medium text-slate-600">
          <Link href="/changelog" className="hover:text-indigo-700">Changelog</Link>
          <Link href="/" className="hover:text-indigo-700">Home</Link>
        </nav>
      </header>
      <section className="mx-auto max-w-3xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
          Public roadmap
        </h1>
        <p className="mt-2 text-slate-600">
          Built in the open. Vote for what your business needs next — the
          most-voted items ship first.
        </p>
        {query.voted && (
          <p className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
            Thanks — your vote is counted.
          </p>
        )}
        <ul className="mt-8 space-y-3">
          {(items.length > 0 ? items : SEED.map((s, i) => ({ id: `seed-${i}`, votes: 0, ...s })))
            .map((item) => (
              <li key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
                <span>
                  <b className="text-slate-900">{item.title}</b>{" "}
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                    item.status === "shipped"
                      ? "bg-emerald-50 text-emerald-700"
                      : item.status === "building"
                        ? "bg-indigo-50 text-indigo-700"
                        : "bg-slate-100 text-slate-600"}`}>
                    {item.status}
                  </span>
                </span>
                {items.length > 0 ? (
                  <form action={voteRoadmap.bind(null, item.id)}>
                    <button className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100">
                      ▲ {item.votes} votes
                    </button>
                  </form>
                ) : (
                  <span className="text-xs text-slate-400">voting opens soon</span>
                )}
              </li>
            ))}
        </ul>
        <form action={suggestRoadmap}
          className="mt-8 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="font-bold text-slate-900">Suggest a feature</h2>
          <div className="mt-3 flex gap-2">
            <input name="title" required minLength={3} maxLength={160}
              placeholder="What would help your business most?"
              className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none focus:border-indigo-500" />
            <button className="shrink-0 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Suggest
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
