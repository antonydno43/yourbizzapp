import { UrbisOrb } from "@/components/urbis/orb";

/** Urbis AI loading skeleton — hero-shaped, so the page never jumps. */
export default function AILoading() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-10 pb-4" aria-label="Loading Urbis AI" role="status">
      <section className="relative overflow-hidden rounded-[2rem] border border-[#e7dfd0] bg-gradient-to-b from-[#fffdf7] to-[#f3ecdc] px-4 pb-8 pt-12 sm:px-8">
        <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
          <UrbisOrb size={84} idSuffix="loading" halo spinning />
          <p className="mt-5 text-sm font-semibold text-[#5d5546]">Waking Urbis up…</p>
          <div className="mt-6 h-9 w-2/3 max-w-md animate-pulse rounded-2xl bg-[#f3ecdc]" aria-hidden />
          <div className="mt-3 h-4 w-1/2 max-w-sm animate-pulse rounded-full bg-[#f3ecdc]" aria-hidden />
          <div className="mt-7 h-[68px] w-full animate-pulse rounded-[1.6rem] border border-[#e7dfd0] bg-white" aria-hidden />
          <div className="mt-5 flex flex-wrap justify-center gap-2" aria-hidden>
            {[120, 150, 105, 135].map((w) => (
              <span key={w} className="h-9 animate-pulse rounded-full bg-[#f3ecdc]" style={{ width: w }} />
            ))}
          </div>
        </div>
      </section>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-hidden>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-40 animate-pulse rounded-3xl border border-[#e7dfd0] bg-[#fffdf7]" />
        ))}
      </div>
    </div>
  );
}
