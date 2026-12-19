"use client";

/**
 * Owner-only QA panel for a public page (?qa=1). The server renders
 * this only after verifying the signed-in user owns this workspace;
 * the run/delete actions re-verify ownership server-side. Shows real
 * submissions (flow, time, created records + links, email status,
 * pass/fail), the test matrix and the gaps list — nothing here is
 * simulated, and an unavailable QA flow says so plainly.
 */

import { useState, useTransition } from "react";
import { deleteQaTestDataAction, runQaTestsAction } from "@/app/p/actions";
import type { QaData } from "./types";

function Badge({ passed, status }: { passed: boolean | null; status: string }) {
  const cls = passed === true
    ? "bg-emerald-700 text-white"
    : passed === false
      ? "bg-red-700 text-white"
      : "bg-black/10 text-slate-800";
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${cls}`}>
      {passed === true ? "PASS" : passed === false ? "FAIL" : status.toUpperCase()}
    </span>
  );
}

export function QaPanel({
  orgId, pageId, pageTitle, pageUrl, ownerEmail, data,
}: {
  orgId: string; pageId: string; pageTitle: string;
  pageUrl: string; ownerEmail: string; data: QaData;
}) {
  const [testEmail, setTestEmail] = useState(ownerEmail);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const run = (kind: "run" | "delete") => {
    if (kind === "delete" &&
        !window.confirm("Delete all QA test data for this workspace? Real customer records are not touched."))
      return;
    setNotice(null);
    startTransition(async () => {
      try {
        const res = kind === "run"
          ? await runQaTestsAction(orgId, pageId, testEmail, pageUrl)
          : await deleteQaTestDataAction(orgId, pageId);
        setNotice({
          ok: res.ok,
          text: res.message ??
            (res.ok
              ? kind === "run"
                ? "Tests finished — refresh this page to see the updated results."
                : "Test data deleted — refresh to confirm the list is clean."
              : "That didn't work — nothing was changed. Please try again."),
        });
      } catch {
        setNotice({ ok: false,
          text: "Couldn't reach the server — nothing was changed. Please try again." });
      }
    });
  };

  return (
    <section aria-label="Owner QA panel"
      className="mb-10 rounded-3xl border-2 border-dashed border-amber-500 bg-amber-50 p-6 text-slate-900 shadow-sm sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-700">
            Owner QA — only you can see this
          </p>
          <h2 className="mt-1 text-2xl font-bold">Page QA: {pageTitle}</h2>
          <p className="mt-1 text-sm text-slate-600">
            Real submissions through this page&apos;s flows, with the records and
            emails each one created. Remove <code>?qa=1</code> to see the page
            exactly as visitors do.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block text-left text-xs font-semibold text-slate-600">
            Test inbox (QA sends real test mail)
            <input type="email" value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              className="mt-1 block w-56 rounded-xl border border-black/10 bg-white px-3 py-2 text-sm text-slate-900" />
          </label>
          <button type="button" disabled={pending} onClick={() => run("run")}
            className="rounded-full bg-emerald-800 px-5 py-2.5 font-semibold text-white disabled:opacity-60">
            {pending ? "Working…" : "Run all tests"}
          </button>
          <button type="button" disabled={pending} onClick={() => run("delete")}
            className="rounded-full border border-red-300 bg-white px-5 py-2.5 font-semibold text-red-700 disabled:opacity-60">
            Delete test data
          </button>
        </div>
      </div>

      {notice && (
        <p role={notice.ok ? "status" : "alert"} aria-live="polite"
          className={`mt-4 rounded-2xl px-5 py-3 font-medium ${
            notice.ok ? "bg-emerald-900 text-yellow-200" : "bg-red-100 text-red-800"}`}>
          {notice.text}
        </p>
      )}
      {data.unavailable && (
        <p role="alert" className="mt-4 rounded-2xl bg-red-100 px-5 py-3 font-medium text-red-800">
          {data.unavailable}
        </p>
      )}

      <h3 className="mt-8 font-bold">Submissions ({data.submissions.length})</h3>
      {data.submissions.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">
          No submissions recorded yet. Submit a form on this page (or run the
          tests) and it will appear here with its records and email status.
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-black/10 text-slate-500">
                <th className="py-2 pr-3 font-semibold">Flow</th>
                <th className="py-2 pr-3 font-semibold">Time</th>
                <th className="py-2 pr-3 font-semibold">Records</th>
                <th className="py-2 pr-3 font-semibold">Email</th>
                <th className="py-2 font-semibold">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5">
              {data.submissions.map((s) => (
                <tr key={s.id} className="align-top">
                  <td className="py-2.5 pr-3 font-medium">
                    {s.flow}{s.isTest ? " (test)" : ""}
                    {s.message && (
                      <span className="block text-xs font-normal text-slate-500">{s.message}</span>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap text-slate-600">
                    {s.time ? new Date(s.time).toLocaleString("en-IN") : "—"}
                  </td>
                  <td className="py-2.5 pr-3">
                    {s.records.length ? s.records.map((r, i) => (
                      <span key={i} className="block">
                        {r.href
                          ? <a href={r.href} className="font-medium text-emerald-800 underline underline-offset-2">{r.label}</a>
                          : r.label}
                      </span>
                    )) : <span className="text-slate-400">none</span>}
                  </td>
                  <td className="py-2.5 pr-3">
                    {s.emails.length ? s.emails.map((e, i) => (
                      <span key={i} className="block">
                        {e.kind ? `${e.kind}: ` : ""}{e.status}
                        {e.to ? ` → ${e.to}` : ""}
                        {e.error ? ` (${e.error})` : ""}
                      </span>
                    )) : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="py-2.5"><Badge passed={s.passed} status={s.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="mt-8 font-bold">Test matrix</h3>
      {data.matrix.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">
          No test results yet — use “Run all tests” above.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-black/5">
          {data.matrix.map((row, i) => (
            <li key={`${row.flow}-${i}`}
              className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <span>
                <span className="font-medium">{row.label}</span>
                <span className="text-slate-500"> · {row.flow}</span>
                {row.detail && <span className="block text-xs text-slate-500">{row.detail}</span>}
              </span>
              <Badge
                passed={/pass/i.test(row.status) ? true : /fail/i.test(row.status) ? false : null}
                status={row.status} />
            </li>
          ))}
        </ul>
      )}

      <h3 className="mt-8 font-bold">Gaps &amp; honest limits</h3>
      {data.gaps.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">No gaps reported.</p>
      ) : (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
          {data.gaps.map((g) => <li key={g}>{g}</li>)}
        </ul>
      )}
    </section>
  );
}
