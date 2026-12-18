import Link from "next/link";
import { Logo, HeroIllustration } from "@/components/brand";
import { Icon } from "@/components/icons";
import { SUITE_APPS } from "@/lib/apps";
import { PLANS } from "@/lib/plans";
import { createServiceClient } from "@/lib/supabase/server";

const SECURITY_POINTS = [
  {
    title: "Tenant isolation in Postgres",
    body: "Every table carries Row Level Security. A workspace can only ever read its own rows — enforced by the database, not just app code.",
  },
  {
    title: "Honeypot anti-bot defence",
    body: "Signup, login, password reset and public lead forms carry honeypot + timing checks and rate limits, so spam bots never reach your CRM.",
  },
  {
    title: "Hashed invite tokens",
    body: "Team invite links are stored only as SHA-256 hashes with 7-day expiry, email matching and strict role rules. Nobody can be invited as owner.",
  },
  {
    title: "Verified payments",
    body: "Razorpay checkout is verified server-side against the actual order, recorded in an idempotent payments ledger. Paying for Starter can never unlock Scale.",
  },
  {
    title: "Hardened browser surface",
    body: "Content-Security-Policy, HSTS, anti-clickjacking and strict referrer headers on every response, plus open-redirect-proof auth callbacks.",
  },
  {
    title: "Append-only audit trail",
    body: "Logins, invites, plan changes and record actions are written to an audit log app users cannot edit or delete.",
  },
];

const FAQS = [
  {
    q: "Is YourBizz connected to Zoho?",
    a: "No. YourBizz is our own suite — we built the apps small companies use Zoho for (CRM, Books, Desk, Projects, People, Forms, Campaigns) as one product under one login, without depending on Zoho.",
  },
  {
    q: "What does the free plan include?",
    a: "Up to 3 users, the CRM, Desk tickets, one web-to-lead form and 500 records — free forever, no card. Every new workspace also gets a 14-day Growth trial with every app unlocked.",
  },
  {
    q: "How do I pay?",
    a: "Razorpay checkout with UPI, cards and net-banking. Plans are per workspace per month (not per user), plus GST as applicable. Payment activates your plan for 30 days and appears in your payment history.",
  },
  {
    q: "Where is my data stored?",
    a: "In a Postgres database with row-level security, with private file storage per workspace. Email is delivered only through Resend. Your customer data is never sent to external AI services — scoring and forecasts are computed in our own backend.",
  },
  {
    q: "Can my whole team use it?",
    a: "Yes. Invite teammates by email with roles — owner, admin, manager, rep and viewer — and switch between workspaces if you belong to more than one.",
  },
];

export default async function LandingPage() {
  // Approved customer testimonials saved in Settings. Public read via
  // the service client (testimonials RLS is member-only); only rows a
  // workspace explicitly approved to publish are shown.
  let testimonials: { customer_name: string; quote: string }[] = [];
  try {
    const svc = await createServiceClient();
    const { data } = await svc.from("testimonials")
      .select("customer_name, quote").eq("approved", true)
      .order("created_at", { ascending: false }).limit(6);
    testimonials = data ?? [];
  } catch { /* pre-migration / no service key: section simply hides */ }
  return (
    <div className="min-h-full bg-white">
      <header className="sticky top-0 z-50 border-b border-slate-100 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
          <Logo />
          <nav className="hidden items-center gap-8 text-sm font-medium text-slate-600 md:flex" aria-label="Main">
            <a href="#apps" className="hover:text-slate-900">Apps</a>
            <a href="#security" className="hover:text-slate-900">Security</a>
            <a href="#pricing" className="hover:text-slate-900">Pricing</a>
            <a href="#faq" className="hover:text-slate-900">FAQ</a>
          </nav>
          <div className="flex items-center gap-2">
            <Link href="/login" className="rounded-lg px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">
              Sign in
            </Link>
            <Link href="/signup" className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700">
              Get started free
            </Link>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="absolute inset-0 -z-10 bg-[radial-gradient(60rem_30rem_at_50%_-10%,#e0e7ff,transparent)]" />
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 pb-20 pt-14 sm:px-6 lg:grid-cols-2 lg:pt-20">
          <div>
            <p className="anim-rise inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Now with Urbis AI + Pages · one login · 14-day Growth trial
            </p>
            <h1 className="anim-rise-1 mt-5 text-4xl font-extrabold leading-[1.08] tracking-tight text-slate-900 sm:text-5xl lg:text-6xl">
              Run your whole business{" "}
              <span className="shimmer-text">in one place.</span>
            </h1>
            <p className="anim-rise-2 mt-5 max-w-xl text-lg leading-relaxed text-slate-600">
              CRM, GST invoicing, support desk, projects, HR, web forms,
              campaigns and automation — the apps small companies pay Zoho for,
              built as one simple suite with one shared customer record.
            </p>
            <div className="anim-rise-3 mt-8 flex flex-wrap gap-3">
              <Link href="/signup" className="rounded-xl bg-indigo-600 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/30 transition hover:bg-indigo-700">
                Start free — no card needed
              </Link>
              <Link href="#apps" className="rounded-xl border border-slate-300 bg-white px-6 py-3.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
                Explore the apps
              </Link>
            </div>
            <div className="anim-rise-3 mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-500">
              <span className="flex items-center gap-1.5"><Icon name="check" className="h-4 w-4 text-emerald-500" /> Free forever plan</span>
              <span className="flex items-center gap-1.5"><Icon name="check" className="h-4 w-4 text-emerald-500" /> Per-workspace pricing</span>
              <span className="flex items-center gap-1.5"><Icon name="check" className="h-4 w-4 text-emerald-500" /> Works on every screen</span>
            </div>
          </div>
          <div className="anim-rise-2">
            <HeroIllustration />
          </div>
        </div>
      </section>

      {/* Suite apps */}
      <section id="apps" className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <h2 className="text-center text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
          Every app your company needs. <span className="text-indigo-600">None of the bloat.</span>
        </h2>
        <p className="mx-auto mt-3 max-w-2xl text-center text-slate-600">
          A lead from a Form becomes a CRM deal, then a Books invoice, then a
          Desk ticket — the same customer record flows through every app.
        </p>
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {SUITE_APPS.map((app, i) => (
            <div
              key={app.id}
              className="anim-rise group rounded-3xl border border-slate-200 bg-white p-5 transition hover:-translate-y-1 hover:border-indigo-200 hover:shadow-xl hover:shadow-indigo-900/5"
              style={{ animationDelay: `${(i % 4) * 0.06}s` }}
            >
              <div className={`flex h-11 w-11 items-center justify-center rounded-xl text-white shadow-sm ${app.tone}`}>
                <Icon name={app.icon} className="h-5 w-5" />
              </div>
              <p className="mt-4 text-[11px] font-bold uppercase tracking-widest text-slate-400">{app.group}</p>
              <h3 className="mt-1 font-bold text-slate-900">{app.name}</h3>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">{app.tagline}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Intelligence */}
      <section className="bg-slate-950 py-20 text-white">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-cyan-400">YourBizz Intelligence</p>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight sm:text-4xl">
              Smart scores. Your data never leaves your backend.
            </h2>
            <p className="mt-4 leading-relaxed text-slate-400">
              Lead scores, win probabilities, next-best-actions and duplicate
              detection are computed by transparent rules inside YourBizz —
              no external AI service ever sees your customer data.
            </p>
            <ul className="mt-6 space-y-3 text-sm text-slate-300">
              {[
                "Lead score 0–100 with human-readable reasons",
                "Deal win probability from stage, age & activity",
                "Next-best-action on every record",
                "Duplicate detection before you create a mess",
              ].map((t) => (
                <li key={t} className="flex items-start gap-2.5">
                  <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" /> {t}
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-3xl border border-slate-800 bg-slate-900 p-6">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Live example — lead score breakdown
            </p>
            <div className="mt-4 space-y-3">
              {[
                { label: "Referral source", pts: "+25", w: "85%" },
                { label: "Complete profile", pts: "+30", w: "100%" },
                { label: "Active in last 2 days", pts: "+15", w: "60%" },
                { label: "Marked qualified", pts: "+20", w: "70%" },
              ].map((r) => (
                <div key={r.label} className="flex items-center gap-3 text-sm">
                  <span className="w-36 shrink-0 truncate text-slate-300 sm:w-44">{r.label}</span>
                  <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-800">
                    <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400" style={{ width: r.w }} />
                  </div>
                  <span className="w-10 shrink-0 text-right font-bold text-cyan-400">{r.pts}</span>
                </div>
              ))}
            </div>
            <div className="mt-5 flex items-center justify-between rounded-2xl bg-slate-800 px-4 py-3">
              <span className="text-sm text-slate-300">Total score</span>
              <span className="text-2xl font-extrabold text-white">
                90 <span className="text-sm font-semibold text-emerald-400">· HOT</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Security */}
      <section id="security" className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <div className="flex items-center justify-center gap-2 text-indigo-600">
          <Icon name="shield" className="h-5 w-5" />
          <p className="text-xs font-bold uppercase tracking-widest">Security first</p>
        </div>
        <h2 className="mt-3 text-center text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
          Built like a bank, priced for a startup
        </h2>
        <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {SECURITY_POINTS.map((s) => (
            <div key={s.title} className="rounded-3xl border border-slate-200 bg-white p-6">
              <h3 className="font-bold text-slate-900">{s.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="border-y border-slate-100 bg-slate-50/60 py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <h2 className="text-center text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
            Pricing that scales with you
          </h2>
          <p className="mt-3 text-center text-slate-600">
            Per workspace, not per user. Start free, upgrade with Razorpay when
            your team grows. GST extra as applicable.
          </p>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            {PLANS.map((p) => (
              <div
                key={p.id}
                className={`flex flex-col rounded-3xl border p-7 ${
                  p.id === "growth"
                    ? "border-indigo-600 bg-white shadow-xl shadow-indigo-900/10 xl:scale-[1.03]"
                    : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-bold text-slate-900">{p.name}</h3>
                  {p.id === "growth" && (
                    <span className="rounded-full bg-indigo-600 px-2.5 py-0.5 text-xs font-bold text-white">POPULAR</span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500">{p.tagline}</p>
                <p className="mt-4">
                  <span className="text-4xl font-extrabold text-slate-900">{p.priceLabel}</span>{" "}
                  <span className="text-sm text-slate-500">{p.per}</span>
                </p>
                <ul className="mt-6 flex-1 space-y-2.5 text-sm text-slate-600">
                  {p.features.map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> {f}
                    </li>
                  ))}
                </ul>
                <Link
                  href="/signup"
                  className={`mt-7 block rounded-xl py-3 text-center text-sm font-semibold transition ${
                    p.id === "growth"
                      ? "bg-indigo-600 text-white hover:bg-indigo-700"
                      : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {p.id === "free" ? "Start free" : "Start 14-day trial"}
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Testimonials (only workspace-approved quotes from Settings) */}
      {testimonials.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
          <h2 className="text-center text-3xl font-extrabold tracking-tight text-slate-900">
            Loved by small companies
          </h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {testimonials.map((t, i) => (
              <figure key={i} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <blockquote className="text-sm leading-relaxed text-slate-700">
                  “{t.quote}”
                </blockquote>
                <figcaption className="mt-4 text-sm font-semibold text-slate-900">
                  {t.customer_name}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      {/* FAQ */}
      <section id="faq" className="mx-auto max-w-3xl px-4 py-20 sm:px-6">
        <h2 className="text-center text-3xl font-extrabold tracking-tight text-slate-900">
          Frequently asked questions
        </h2>
        <div className="mt-10 space-y-3">
          {FAQS.map((f) => (
            <details key={f.q} className="group rounded-2xl border border-slate-200 bg-white px-5 py-4">
              <summary className="cursor-pointer list-none font-semibold text-slate-900 marker:hidden">
                {f.q}
              </summary>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6">
        <div className="relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-indigo-600 via-violet-600 to-cyan-500 px-6 py-14 text-center text-white sm:px-8">
          <div className="absolute -left-10 -top-10 h-48 w-48 rounded-full bg-white/10 blur-2xl" />
          <div className="absolute -bottom-16 -right-8 h-56 w-56 rounded-full bg-white/10 blur-2xl" />
          <h2 className="relative text-3xl font-extrabold tracking-tight sm:text-4xl">
            Your business, beautifully organised.
          </h2>
          <p className="relative mx-auto mt-3 max-w-xl text-indigo-100">
            Set up your workspace in under two minutes. Invite your team, capture
            your first lead, and send your first invoice today.
          </p>
          <Link href="/signup" className="relative mt-7 inline-block rounded-xl bg-white px-7 py-3.5 text-sm font-bold text-indigo-700 shadow-lg transition hover:bg-indigo-50">
            Create your workspace →
          </Link>
        </div>
      </section>

      <footer className="border-t border-slate-100 py-10">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-6 px-4 sm:px-6">
          <div>
            <Logo />
            <p className="mt-2 text-sm text-slate-400">
              © {new Date().getFullYear()} YourBizz. Built for small companies that
              want to run like big ones.
            </p>
          </div>
          <nav className="flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium text-slate-500" aria-label="Footer">
            <a href="#apps" className="hover:text-slate-900">Apps</a>
            <a href="#pricing" className="hover:text-slate-900">Pricing</a>
            <Link href="/privacy" className="hover:text-slate-900">Privacy</Link>
            <Link href="/terms" className="hover:text-slate-900">Terms</Link>
            <Link href="/refund" className="hover:text-slate-900">Refunds</Link>
            <Link href="/about" className="hover:text-slate-900">About</Link>
            <Link href="/blog" className="hover:text-slate-900">Blog</Link>
            <Link href="/academy" className="hover:text-slate-900">Academy</Link>
            <Link href="/help" className="hover:text-slate-900">Help centre</Link>
            <Link href="/compare" className="hover:text-slate-900">Compare</Link>
            <Link href="/enterprise" className="hover:text-slate-900">Enterprise</Link>
            <Link href="/migration" className="hover:text-slate-900">Switch to YourBizz</Link>
            <Link href="/roi" className="hover:text-slate-900">ROI calculator</Link>
            <Link href="/glossary" className="hover:text-slate-900">Glossary</Link>
            <Link href="/changelog" className="hover:text-slate-900">Changelog</Link>
            <Link href="/roadmap" className="hover:text-slate-900">Roadmap</Link>
            <Link href="/security" className="hover:text-slate-900">Security</Link>
            <Link href="/trust" className="hover:text-slate-900">Trust</Link>
            <Link href="/status" className="hover:text-slate-900">Status</Link>
            <Link href="/partners" className="hover:text-slate-900">Partners</Link>
            <Link href="/careers" className="hover:text-slate-900">Careers</Link>
            <Link href="/press" className="hover:text-slate-900">Press</Link>
            <Link href="/login" className="hover:text-slate-900">Sign in</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
