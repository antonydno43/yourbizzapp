import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = { title: "Careers — YourBizz" };

export default function CareersPage() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <Link href="/" className="text-sm font-medium text-slate-600 hover:text-indigo-700">Home</Link>
      </header>
      <section className="mx-auto max-w-4xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Careers</h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          We build the operating system for India&apos;s small companies.
          Small team, big ownership, remote-friendly within India.
        </p>
        <div className="mt-8 space-y-4">
          {[
            ["Full-stack engineer (Next.js + Postgres)", "Own modules end-to-end: schema, RLS, UI, tests."],
            ["Customer success specialist (Hindi + English)", "Onboard businesses, run training, feed product insight."],
            ["Growth marketer", "Content, partnerships with CAs/agencies, festive campaigns."],
          ].map(([role, desc]) => (
            <div key={role} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="font-bold text-slate-900">{role}</p>
              <p className="mt-1 text-sm text-slate-500">{desc}</p>
              <a href="mailto:careers@yourbizz.app" className="mt-3 inline-block text-sm font-semibold text-indigo-700">
                Apply: careers@yourbizz.app
              </a>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
