import Link from "next/link";
import { Logo } from "@/components/brand";

export default function NotFound() {
  return (
    <div className="flex min-h-full items-center justify-center bg-[#faf6ec] px-4 py-12">
      <div className="w-full max-w-md text-center">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="anim-pop rounded-3xl border border-slate-200 bg-white p-8 shadow-xl shadow-slate-900/5">
          <p className="text-5xl font-extrabold tracking-tight text-indigo-600">404</p>
          <h1 className="mt-3 text-xl font-bold text-slate-900">This page wandered off</h1>
          <p className="mt-2 text-sm text-slate-500">
            The link may be old, or the page has moved. Your workspace and data are safe.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link href="/dashboard"
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 hover:bg-indigo-700">
              Go to dashboard
            </Link>
            <Link href="/"
              className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Back to home
            </Link>
          </div>
          <p className="mt-4 text-xs text-slate-400">
            Looking for help? <Link href="/help" className="font-semibold text-indigo-600">Visit the help centre</Link>.
          </p>
        </div>
      </div>
    </div>
  );
}
